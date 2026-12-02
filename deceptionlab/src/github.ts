import {
  INCIDENT_WINDOW_MS,
  type IncidentRow,
  type Intel,
  type JourneyStep,
  type TimelineEvent,
  issueEligible,
  issueTitle,
  mergeBody,
  parseKinds,
  renderIssueSection,
} from './engine';
import type { Env } from './types';

const LEASE_MS = 60_000; // at most one GitHub write per incident per minute; also dedupes concurrent creates

function gh(env: Env, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${env.GITHUB_API ?? 'https://api.github.com'}/repos/${env.GITHUB_REPO}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'deceptionlab',
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const sevLabel = (s: string) => `severity:${s.toLowerCase()}`;
const CONTAIN_LABEL = 'contain-recommended';

/** Tag-only containment: a canary was used AND the source tried an operation inside the fake admin. */
const containRecommended = (inc: IncidentRow) => {
  const k = parseKinds(inc.kinds);
  return k.includes('canary_reuse') && k.includes('action_attempt');
};

/** Collect what the source touched from event details (names only, already sanitized at ingest). */
async function loadIntel(db: D1Database, id: number): Promise<Intel> {
  const rows = await db
    .prepare(
      `SELECT detail FROM events WHERE incident_id = ?1 AND detail IS NOT NULL
         AND kind IN ('file_discovery','backup_discovery','canary_reuse','login_attempt','human_check','exploration','action_attempt')
       GROUP BY detail LIMIT 200`,
    )
    .bind(id)
    .all<{ detail: string }>();
  const sets = { planted: new Set<string>(), canaries: new Set<string>(), pages: new Set<string>(), actions: new Set<string>(), gates: new Set<string>() };
  for (const { detail } of rows.results) {
    try {
      const d = JSON.parse(detail) as Record<string, unknown>;
      if (typeof d.planted === 'string') sets.planted.add(d.planted.slice(0, 24));
      if (typeof d.canary === 'string') sets.canaries.add(d.canary.slice(0, 24));
      if (typeof d.page === 'string') sets.pages.add(d.page.slice(0, 40));
      if (typeof d.action === 'string') sets.actions.add(d.action.slice(0, 40));
      if (d.gate === 'passed') sets.gates.add('login passed');
      if (d.gate === 'failed') sets.gates.add(`login failed (${String(d.reasons ?? '').replace(/[^a-z_,]/g, '').slice(0, 40)})`);
      if (typeof d.step === 'string' && d.step !== 'view') sets.gates.add(`device check ${d.step.replace(/[^a-z_]/g, '').slice(0, 20)}`);
    } catch {
      /* ignore malformed detail */
    }
  }
  const cap = (s: Set<string>) => [...s].slice(0, 20);
  return { planted: cap(sets.planted), canaries: cap(sets.canaries), pages: cap(sets.pages), actions: cap(sets.actions), gates: cap(sets.gates) };
}

async function claim(env: Env, id: number, now: number, cond: string): Promise<boolean> {
  const r = await env.DB.prepare(
    `UPDATE incidents SET synced_at = ?1 WHERE id = ?2 AND (synced_at IS NULL OR synced_at <= ?3) AND ${cond}`,
  )
    .bind(now, id, now - LEASE_MS)
    .run();
  return r.meta.changes === 1;
}

/** A closed issue is reopened only for an ACTIVE incident whose last activity is newer than the moment it was closed. */
export function shouldReopen(issue: { state?: string; closed_at?: string | null }, inc: Pick<IncidentRow, 'status' | 'last_seen'>): boolean {
  if (issue.state !== 'closed' || inc.status !== 'active') return false;
  const closedAt = issue.closed_at ? Date.parse(issue.closed_at) : NaN;
  return Number.isFinite(closedAt) && closedAt < inc.last_seen;
}

/** Create the incident's GitHub issue, or update the existing one. Never creates duplicates. */
export async function syncIncident(env: Env, id: number, now = Date.now()): Promise<void> {
  if (!env.GITHUB_TOKEN) return;
  const db = env.DB;
  const inc = await db.prepare('SELECT * FROM incidents WHERE id = ?1').bind(id).first<IncidentRow>();
  if (!inc || !issueEligible(inc, Number(env.ISSUE_MIN_SCORE ?? 5))) return;

  const creating = inc.issue_number === null;
  if (!creating && !inc.dirty) return;
  if (!(await claim(env, id, now, creating ? 'issue_number IS NULL' : 'dirty = 1'))) return;

  const [journeyRes, timelineRes] = await db.batch([
    db
      .prepare('SELECT kind, MIN(ts) AS ts, path FROM events WHERE incident_id = ?1 GROUP BY kind ORDER BY ts')
      .bind(id),
    db
      .prepare('SELECT ts, method, path, kind FROM events WHERE incident_id = ?1 ORDER BY id DESC LIMIT 40')
      .bind(id),
  ]);
  const journey = journeyRes.results as unknown as JourneyStep[];
  const timeline = (timelineRes.results as unknown as TimelineEvent[]).reverse();
  const section = renderIssueSection(inc, journey, timeline, await loadIntel(db, id));

  if (creating) {
    const res = await gh(env, 'POST', '/issues', {
      title: issueTitle(inc),
      body: mergeBody(null, section),
      labels: ['deceptionlab', sevLabel(inc.severity), ...(containRecommended(inc) ? [CONTAIN_LABEL] : [])],
    });
    if (!res.ok) throw new Error(`issue create failed: ${res.status}`);
    const { number } = (await res.json()) as { number: number };
    await db
      .prepare('UPDATE incidents SET issue_number = ?1, issue_severity = ?2 WHERE id = ?3')
      .bind(number, inc.severity, id)
      .run();
  } else {
    const n = inc.issue_number!;
    const cur = await gh(env, 'GET', `/issues/${n}`);
    if (!cur.ok) throw new Error(`issue read failed: ${cur.status}`);
    const curIssue = (await cur.json()) as {
      body: string | null;
      labels?: { name: string }[];
      state?: string;
      closed_at?: string | null;
    };
    const existing = curIssue.body;
    // Closing an issue means "triaged", not "ignore this source": if it is still active and has new activity since
    // the issue was closed, reopen it. The routine "ended" update (no new activity) never reopens.
    const reopen = shouldReopen(curIssue, inc);
    const res = await gh(env, 'PATCH', `/issues/${n}`, {
      title: issueTitle(inc),
      body: mergeBody(existing, section),
      ...(reopen ? { state: 'open', state_reason: 'reopened' } : {}),
    });
    if (!res.ok) throw new Error(`issue update failed: ${res.status}`);
    if (reopen) await gh(env, 'POST', `/issues/${n}/comments`, { body: 'Reopened: new activity from this source after the issue was closed.' });

    if (containRecommended(inc) && !curIssue.labels?.some((l) => l.name === CONTAIN_LABEL)) {
      await gh(env, 'POST', `/issues/${n}/labels`, { labels: [CONTAIN_LABEL] });
    }

    if (inc.issue_severity && inc.issue_severity !== inc.severity) {
      await gh(env, 'POST', `/issues/${n}/labels`, { labels: [sevLabel(inc.severity)] });
      await gh(env, 'DELETE', `/issues/${n}/labels/${encodeURIComponent(sevLabel(inc.issue_severity))}`);
      await gh(env, 'POST', `/issues/${n}/comments`, {
        body: `Severity escalated: **${inc.issue_severity}** → **${inc.severity}** (score ${inc.score}).`,
      });
      await db.prepare('UPDATE incidents SET issue_severity = ?1 WHERE id = ?2').bind(inc.severity, id).run();
    }
  }

  // Clear the dirty flag only if nothing new arrived while we were writing.
  await db.prepare('UPDATE incidents SET dirty = 0 WHERE id = ?1 AND last_seen <= ?2').bind(id, inc.last_seen).run();
}

/** Cron: mark idle incidents ended, then flush every incident with pending changes. */
export async function flushPending(env: Env, now = Date.now()): Promise<void> {
  const db = env.DB;
  await db
    .prepare(
      `UPDATE incidents SET status = 'ended', dirty = 1 WHERE status = 'active' AND last_seen < ?1`,
    )
    .bind(now - INCIDENT_WINDOW_MS)
    .run();
  const pending = await db
    .prepare(
      `SELECT id FROM incidents WHERE dirty = 1 AND (synced_at IS NULL OR synced_at <= ?1) ORDER BY last_seen DESC LIMIT 20`,
    )
    .bind(now - LEASE_MS)
    .all<{ id: number }>();
  for (const { id } of pending.results) {
    try {
      await syncIncident(env, id, now);
    } catch (err) {
      console.error('sync failed', id, err);
    }
  }
}
