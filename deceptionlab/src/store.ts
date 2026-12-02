import {
  INCIDENT_WINDOW_MS,
  KIND_META,
  type IncidentRow,
  type Kind,
  classify,
  parseKinds,
  severityFor,
} from './engine';
import type { Env } from './types';

export const MAX_EVENTS_PER_INCIDENT = 500;
const HOUR = 3_600_000;

export interface RecordInput {
  now: number;
  actor: string;
  ip: string;
  method: string;
  path: string;
  query: string;
  ua: string;
  country: string | null;
  asn: string | null;
  kind: Kind;
  detail?: Record<string, string | number | boolean>;
}

/** Correlate the request into the actor's open incident (or open a new one). Returns the incident id. */
export async function recordEvent(env: Env, e: RecordInput): Promise<number> {
  const db = env.DB;
  const meta = KIND_META[e.kind];

  const open = await db
    .prepare('SELECT * FROM incidents WHERE actor = ?1 AND last_seen > ?2 ORDER BY last_seen DESC LIMIT 1')
    .bind(e.actor, e.now - INCIDENT_WINDOW_MS)
    .first<IncidentRow>();

  let incidentId: number;
  let storeEvent = true;

  if (!open) {
    const kinds: Kind[] = [e.kind];
    const res = await db
      .prepare(
        `INSERT INTO incidents (actor, first_seen, last_seen, score, severity, classification, kinds, event_count, country, asn, ua, dirty)
         VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8, ?9, 1)`,
      )
      .bind(e.actor, e.now, meta.weight, severityFor(meta.weight, kinds), classify(kinds), e.kind, e.country, e.asn, e.ua)
      .run();
    incidentId = res.meta.last_row_id as number;
  } else {
    incidentId = open.id;
    const kinds = Array.from(new Set([...parseKinds(open.kinds), e.kind]));
    const score = open.score + meta.weight;
    storeEvent = open.event_count < MAX_EVENTS_PER_INCIDENT; // flood guard: keep counting, stop storing
    await db
      .prepare(
        `UPDATE incidents SET last_seen = ?1, score = score + ?2, event_count = event_count + 1,
           kinds = ?3, severity = ?4, classification = ?5, dirty = 1 WHERE id = ?6`,
      )
      .bind(e.now, meta.weight, kinds.join(','), severityFor(score, kinds), classify(kinds), incidentId)
      .run();
  }

  const hour = e.now - (e.now % HOUR);
  const stmts = [
    db
      .prepare(
        `INSERT INTO hourly (hour, requests, triggers) VALUES (?1, 1, ?2)
         ON CONFLICT(hour) DO UPDATE SET requests = requests + 1, triggers = triggers + excluded.triggers`,
      )
      .bind(hour, meta.stage > 0 ? 1 : 0),
  ];
  if (storeEvent) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO events (ts, incident_id, actor, ip, method, path, query, ua, kind, stage, weight, detail)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
        )
        .bind(
          e.now, incidentId, e.actor, e.ip, e.method, e.path, e.query, e.ua,
          e.kind, meta.stage, meta.weight, e.detail ? JSON.stringify(e.detail) : null,
        ),
    );
  }
  await db.batch(stmts);
  return incidentId;
}

export async function purgeOldEvents(env: Env, now: number): Promise<void> {
  const days = Number(env.RETENTION_DAYS ?? 90);
  await env.DB.prepare('DELETE FROM events WHERE ts < ?1').bind(now - days * 86_400_000).run();
}
