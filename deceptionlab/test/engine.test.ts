import { describe, expect, it } from 'vitest';
import { BEGIN, END, classify, issueEligible, mergeBody, renderIssueSection, severityFor, type IncidentRow } from '../src/engine';
import { deriveCanaries, handleTrap } from '../src/traps';
import { mdCode, normalizePath } from '../src/util';

const inc = (o: Partial<IncidentRow> = {}): IncidentRow => ({
  id: 104, actor: 'abcdef0123456789', first_seen: 0, last_seen: 1000, score: 15, severity: 'HIGH',
  classification: 'Automated reconnaissance', kinds: 'file_discovery,login_attempt', event_count: 4,
  country: 'US', asn: '1234', ua: 'curl/8', status: 'active', issue_number: null, issue_severity: null,
  synced_at: null, dirty: 1, ...o,
});

describe('scoring', () => {
  it('maps score to severity and escalates canary reuse', () => {
    expect(severityFor(2, ['probe'])).toBe('LOW');
    expect(severityFor(12, [])).toBe('HIGH');
    expect(severityFor(30, [])).toBe('CRITICAL');
    expect(severityFor(10, ['canary_reuse'])).toBe('HIGH');
  });
  it('classifies', () => {
    expect(classify(['canary_reuse'])).toBe('Canary credential reuse');
    expect(classify(['file_discovery', 'backup_discovery', 'ssh_config'])).toBe('Multi-stage reconnaissance');
    expect(classify(['probe'])).toBe('Automated reconnaissance');
  });
  it('requires a real trigger, not just probe noise, for an issue', () => {
    expect(issueEligible({ score: 50, kinds: 'probe' }, 5)).toBe(false);
    expect(issueEligible({ score: 5, kinds: 'probe,file_discovery' }, 5)).toBe(true);
    expect(issueEligible({ score: 3, kinds: 'file_discovery' }, 5)).toBe(false);
  });
});

describe('issue rendering', () => {
  it('neutralises attacker-controlled markdown/mentions/table breaks', () => {
    const evil = '@octocat `x` | [a](http://e)\n# h';
    expect(mdCode(evil)).not.toMatch(/[\n|]/);
    const body = renderIssueSection(inc({ ua: evil }), [{ kind: 'probe', ts: 0, path: evil }], [{ ts: 0, method: 'GET', path: evil, kind: 'probe' }]);
    // strip code spans: nothing attacker-controlled may remain outside them
    const outside = body.replace(/`[^`\n]*`/g, '');
    expect(outside).not.toMatch(/@octocat|\[a\]\(|http:\/\/e/);
  });
  it('preserves analyst edits outside the generated block', () => {
    const first = mergeBody(null, `${BEGIN}\nv1\n${END}`);
    const edited = first.replace('- [ ] Triaged', '- [x] Triaged') + '\nmy notes';
    const next = mergeBody(edited, `${BEGIN}\nv2\n${END}`);
    expect(next).toContain('v2');
    expect(next).not.toContain('v1');
    expect(next).toContain('- [x] Triaged');
    expect(next).toContain('my notes');
  });
});

describe('traps', () => {
  const run = async (method: string, path: string, headers: Record<string, string> = {}, body = '') => {
    const canaries = await deriveCanaries('seed');
    return { c: canaries, hit: handleTrap({ method, path, headers: new Headers(headers), body, canaries, sessionToken: 'tok' }) };
  };
  it('normalises paths', () => expect(normalizePath('//Admin/%4cogin/')).toBe('/admin/login'));
  it('derives deterministic, deployment-unique canaries', async () => {
    const a = await deriveCanaries('s1');
    const b = await deriveCanaries('s2');
    expect(a.apiKey).not.toBe(b.apiKey);
    expect(a.apiKey).toMatch(/^dlk_live_/);
  });
  it('serves the decoy env and records discovery', async () => {
    const { hit, c } = await run('GET', '/.env');
    expect(hit.kind).toBe('file_discovery');
    expect(await hit.res.text()).toContain(c.password);
  });
  it('wrong login is an attempt; canary login is canary_reuse; dashboard needs cookie', async () => {
    const { hit: bad } = await run('POST', '/admin/login', {}, 'username=root&password=hunter2');
    expect(bad.kind).toBe('login_attempt');
    expect(bad.detail).toEqual({ user: 'root', pass_len: 7 }); // password itself never stored
    const c = await deriveCanaries('seed');
    const { hit: good } = await run('POST', '/admin/login', {}, `username=${c.user}&password=${c.password}`);
    expect(good.kind).toBe('canary_reuse');
    expect((await run('GET', '/admin/dashboard')).hit.kind).toBe('dashboard_unauth');
    expect((await run('GET', '/admin/dashboard', { cookie: 'dl_sess=tok' })).hit.kind).toBe('dashboard_access');
  });
  it('api: no key enumerates, canary key is reuse', async () => {
    expect((await run('GET', '/api/v1/users')).hit.kind).toBe('api_enum');
    const c = await deriveCanaries('seed');
    expect((await run('GET', '/api/v1/users', { authorization: `Bearer ${c.apiKey}` })).hit.kind).toBe('canary_reuse');
  });
  it('backup, ssh, unknown', async () => {
    expect((await run('GET', '/backup.sql')).hit.kind).toBe('backup_discovery');
    expect((await run('GET', '/.ssh/config')).hit.kind).toBe('ssh_config');
    expect((await run('GET', '/nope')).hit.res.status).toBe(404);
  });
});
