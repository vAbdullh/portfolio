import { mdCode } from './util';

export type Kind =
  | 'probe'
  | 'file_discovery'
  | 'admin_page'
  | 'login_attempt'
  | 'dashboard_unauth'
  | 'dashboard_access'
  | 'api_enum'
  | 'backup_discovery'
  | 'ssh_config'
  | 'canary_reuse';

export type Severity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

/** stage = position in the planned kill chain (see README); weight = score contribution. */
export const KIND_META: Record<Kind, { stage: number; weight: number; label: string }> = {
  probe: { stage: 0, weight: 1, label: 'Unmapped path probe' },
  file_discovery: { stage: 1, weight: 3, label: 'Decoy credentials file fetched' },
  admin_page: { stage: 2, weight: 2, label: 'Fake admin login page viewed' },
  login_attempt: { stage: 2, weight: 3, label: 'Fake admin login attempted' },
  dashboard_unauth: { stage: 3, weight: 2, label: 'Fake dashboard requested without session' },
  dashboard_access: { stage: 3, weight: 4, label: 'Fake dashboard explored' },
  api_enum: { stage: 4, weight: 3, label: 'Fake API enumerated' },
  backup_discovery: { stage: 5, weight: 5, label: 'Fake database backup fetched' },
  canary_reuse: { stage: 6, weight: 10, label: 'Canary credential reused' },
  ssh_config: { stage: 7, weight: 4, label: 'Fake SSH configuration fetched' },
};

export interface IncidentRow {
  id: number;
  actor: string;
  first_seen: number;
  last_seen: number;
  score: number;
  severity: Severity;
  classification: string;
  kinds: string;
  event_count: number;
  country: string | null;
  asn: string | null;
  ua: string | null;
  status: 'active' | 'ended';
  issue_number: number | null;
  issue_severity: string | null;
  synced_at: number | null;
  dirty: number;
}

export interface JourneyStep {
  kind: string;
  ts: number;
  path: string;
}
export interface TimelineEvent {
  ts: number;
  method: string;
  path: string;
  kind: string;
}

export const INCIDENT_WINDOW_MS = 6 * 60 * 60 * 1000;

export function parseKinds(csv: string): Kind[] {
  return csv.split(',').filter((k): k is Kind => k in KIND_META);
}

export function severityFor(score: number, kinds: Kind[]): Severity {
  let sev: Severity = score >= 25 ? 'CRITICAL' : score >= 12 ? 'HIGH' : score >= 5 ? 'MEDIUM' : 'LOW';
  if (kinds.includes('canary_reuse') && (sev === 'LOW' || sev === 'MEDIUM')) sev = 'HIGH';
  return sev;
}

export function classify(kinds: Kind[]): string {
  if (kinds.includes('canary_reuse')) return 'Canary credential reuse';
  if (kinds.includes('login_attempt')) return 'Credential guessing against decoy admin';
  if (kinds.filter((k) => k !== 'probe').length >= 3) return 'Multi-stage reconnaissance';
  return 'Automated reconnaissance';
}

/** An incident is "correlated" once it has score AND at least one real honeypot trigger. */
export function issueEligible(inc: Pick<IncidentRow, 'score' | 'kinds'>, minScore: number): boolean {
  return inc.score >= minScore && parseKinds(inc.kinds).some((k) => k !== 'probe');
}

export const incidentRef = (id: number) => `HP-${id}`;

export const issueTitle = (inc: IncidentRow) =>
  `[${inc.severity}] ${inc.classification} detected – Incident ${incidentRef(inc.id)}`;

const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

export const BEGIN = '<!-- deceptionlab:begin -->';
export const END = '<!-- deceptionlab:end -->';

export function renderIssueSection(
  inc: IncidentRow,
  journey: JourneyStep[],
  timeline: TimelineEvent[],
): string {
  const lines: string[] = [];
  lines.push(BEGIN);
  lines.push(`## Incident ${incidentRef(inc.id)}`);
  lines.push('');
  lines.push('| Field | Value |');
  lines.push('|---|---|');
  lines.push(`| Status | ${inc.status === 'active' ? 'Active' : 'Ended (no activity for 6h)'} |`);
  lines.push(`| Severity | **${inc.severity}** (score ${inc.score}) |`);
  lines.push(`| Classification | ${mdCode(inc.classification)} |`);
  lines.push(`| First seen | ${iso(inc.first_seen)} |`);
  lines.push(`| Last seen | ${iso(inc.last_seen)} |`);
  lines.push(`| Events | ${inc.event_count} |`);
  lines.push(`| Source (HMAC id) | ${mdCode(inc.actor.slice(0, 12))} |`);
  lines.push(`| Country / ASN | ${mdCode(inc.country ?? '?', 8)} / ${mdCode(inc.asn ?? '?', 12)} |`);
  lines.push(`| User-Agent | ${mdCode(inc.ua ?? '-', 160)} |`);
  lines.push('');
  lines.push('### Attack journey');
  lines.push('');
  if (journey.length === 0) lines.push('_No steps recorded._');
  journey.forEach((s, i) => {
    const meta = KIND_META[s.kind as Kind];
    lines.push(`${i + 1}. \`${iso(s.ts)}\` ${meta ? meta.label : mdCode(s.kind)} — ${mdCode(s.path, 80)}`);
  });
  lines.push('');
  lines.push(`### Recent timeline (last ${timeline.length})`);
  lines.push('');
  lines.push('| Time (UTC) | Request | Kind |');
  lines.push('|---|---|---|');
  for (const e of timeline) {
    lines.push(`| ${iso(e.ts)} | ${mdCode(`${e.method} ${e.path}`, 90)} | ${mdCode(e.kind, 24)} |`);
  }
  lines.push('');
  lines.push(
    '> A source hash is not a unique attacker: NAT, proxies and shared scanners collapse many actors into one. ' +
      'All decoy content is synthetic. Raw evidence stays in the private D1 store.',
  );
  lines.push(END);
  return lines.join('\n');
}

/** Replace only our block so analyst notes/checkboxes written in the issue survive updates. */
export function mergeBody(existing: string | null, generated: string): string {
  if (!existing) return generated + '\n\n## Investigation\n\n- [ ] Triaged\n- [ ] Reviewed\n- [ ] Closed\n';
  const a = existing.indexOf(BEGIN);
  const b = existing.indexOf(END);
  if (a === -1 || b === -1 || b < a) return generated + '\n\n' + existing;
  return existing.slice(0, a) + generated + existing.slice(b + END.length);
}
