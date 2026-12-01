import { clean } from './util';
import type { Env } from './types';
import { INCIDENT_WINDOW_MS, incidentRef } from './engine';

const DAY = 86_400_000;

/** Public, sanitized aggregates. No IPs (raw or hashed), no payloads, no issue links. */
export async function publicStats(env: Env, now = Date.now()) {
  const db = env.DB;
  const since = now - DAY;
  const [totals, sources, logins, active, sev, paths, uas, hours, recent] = await db.batch([
    db.prepare('SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(triggers),0) AS triggers FROM hourly'),
    db.prepare('SELECT COUNT(DISTINCT actor) AS n FROM incidents'),
    db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind IN ('login_attempt') OR (kind='canary_reuse' AND detail LIKE '%admin_login%')"),
    db.prepare('SELECT COUNT(*) AS n FROM incidents WHERE last_seen > ?1').bind(now - 30 * 60_000),
    db.prepare('SELECT severity, COUNT(*) AS n FROM incidents WHERE score >= 5 GROUP BY severity'),
    db.prepare('SELECT path, COUNT(*) AS n FROM events WHERE ts > ?1 GROUP BY path ORDER BY n DESC LIMIT 8').bind(since),
    db.prepare("SELECT ua, COUNT(*) AS n FROM events WHERE ts > ?1 AND ua <> '' GROUP BY ua ORDER BY n DESC LIMIT 8").bind(since),
    db.prepare('SELECT hour, requests, triggers FROM hourly WHERE hour > ?1 ORDER BY hour').bind(now - DAY),
    db.prepare(
      'SELECT id, severity, classification, event_count, first_seen, last_seen, country, status, issue_number FROM incidents WHERE score >= 5 ORDER BY last_seen DESC LIMIT 10',
    ),
  ]);
  const one = <T>(r: D1Result) => (r.results[0] ?? {}) as T;
  const t = one<{ requests: number; triggers: number }>(totals);
  return {
    generated_at: now,
    note: 'Unique sources are hashed IPs, not unique attackers. All decoy content is synthetic.',
    totals: {
      requests: t.requests ?? 0,
      honeypot_triggers: t.triggers ?? 0,
      unique_sources: one<{ n: number }>(sources).n ?? 0,
      decoy_login_attempts: one<{ n: number }>(logins).n ?? 0,
      active_incidents_30m: one<{ n: number }>(active).n ?? 0,
    },
    incidents_by_severity: sev.results,
    top_endpoints_24h: (paths.results as { path: string; n: number }[]).map((r) => ({ path: clean(r.path, 80), count: r.n })),
    top_user_agents_24h: (uas.results as { ua: string; n: number }[]).map((r) => ({ ua: clean(r.ua, 100), count: r.n })),
    hourly_24h: hours.results,
    recent_incidents: (recent.results as Record<string, any>[]).map((r) => ({
      ref: incidentRef(r.id),
      severity: r.severity,
      classification: clean(r.classification, 60),
      events: r.event_count,
      first_seen: r.first_seen,
      last_seen: r.last_seen,
      country: clean(r.country ?? '?', 4),
      state: r.status === 'active' && now - r.last_seen < INCIDENT_WINDOW_MS ? 'active' : 'ended',
      tracked_on_github: r.issue_number !== null,
    })),
  };
}
