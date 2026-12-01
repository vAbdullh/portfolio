import { describe, expect, it } from 'vitest';
import { BEGIN, END, classify, inferObjective, issueEligible, mergeBody, renderIssueSection, severityFor, type IncidentRow } from '../src/engine';
import { actionFor, deriveCanaries, handleTrap } from '../src/traps';
import { sessionCookieValue, verifySession } from '../src/session';
import { hmacHex, mdCode, normalizePath } from '../src/util';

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

describe('objective', () => {
  const none = { planted: [], canaries: [], pages: [], actions: [] };
  it('infers a likely objective from actions, then pages, then kinds', () => {
    expect(inferObjective({ ...none, actions: ['export_data'] }, [])).toEqual(['Data theft']);
    expect(inferObjective({ ...none, actions: ['create_account', 'reveal_secrets'] }, [])).toEqual([
      'Persistence / privilege change',
      'Credential harvesting',
    ]);
    expect(inferObjective({ ...none, pages: ['messages'] }, [])).toEqual(['Personal data discovery']);
    expect(inferObjective(none, ['canary_reuse'])).toEqual(['Account takeover']);
    expect(inferObjective(none, ['file_discovery'])).toEqual(['Reconnaissance']);
    expect(inferObjective(none, ['probe'])).toEqual([]);
  });
  it('classifies post-auth abuse above plain canary reuse', () => {
    expect(classify(['canary_reuse', 'action_attempt'])).toBe('Post-authentication abuse of decoy admin');
  });
  it('renders canary, pages, actions and objective safely', () => {
    const body = renderIssueSection(inc({ kinds: 'canary_reuse,action_attempt' }), [], [], {
      planted: ['C2-passwords'], canaries: ['C2-passwords'], pages: ['users', '@evil'], actions: ['export_data'],
    });
    expect(body).toContain('`C2-passwords`');
    expect(body).toContain('Data theft');
    expect(body.replace(/`[^`\n]*`/g, '')).not.toContain('@evil');
  });
});

describe('traps', () => {
  const SEED = 'seed';
  const run = async (method: string, path: string, headers: Record<string, string> = {}, body = '') => {
    const canaries = await deriveCanaries(SEED);
    return { c: canaries, hit: handleTrap({ method, path, headers: new Headers(headers), body, canaries, sessionToken: 'tok', authed: 'cookie' in headers }) };
  };
  const authed = { cookie: 'dl_sess=tok' };

  it('normalises paths', () => expect(normalizePath('//Admin/%4cogin/')).toBe('/admin/login'));
  it('derives deterministic, deployment-unique canaries with distinct per-file passwords', async () => {
    const a = await deriveCanaries('s1');
    const b = await deriveCanaries('s2');
    expect(a.apiKey).not.toBe(b.apiKey);
    expect(a.apiKey).toMatch(/^dlk_live_/);
    expect(new Set(Object.values(a.passwords)).size).toBe(3);
    expect(a.user).toMatch(/@folio-cms\.invalid$/);
  });

  it('stage 1: each decoy file leaks its own canary and records which one', async () => {
    const env = await run('GET', '/.env');
    expect(env.hit.kind).toBe('file_discovery');
    expect(env.hit.detail).toMatchObject({ file: '/.env', planted: 'C1-env' });
    expect(await env.hit.res.text()).toContain(env.c.passwords['C1-env']);
    const pw = await run('GET', '/passwords.env');
    expect(pw.hit.detail).toMatchObject({ planted: 'C2-passwords' });
    const txt = await pw.hit.res.text();
    expect(txt).toContain(pw.c.user);
    expect(txt).toContain(pw.c.passwords['C2-passwords']);
    expect(txt).not.toContain(pw.c.passwords['C1-env']);
    const bak = await run('GET', '/backup.sql');
    expect(bak.hit.kind).toBe('backup_discovery');
    expect(await bak.hit.res.text()).toContain(bak.c.passwords['C3-backup']);
  });

  it('stage 2: wrong login is an attempt; password never stored, method recorded', async () => {
    const { hit } = await run('POST', '/admin/login', {}, 'username=root&password=hunter2');
    expect(hit.kind).toBe('login_attempt');
    expect(hit.detail).toEqual({ via: 'admin_login', method: 'form', user: 'root', pass_len: 7 });
    expect(JSON.stringify(hit.detail)).not.toContain('hunter2');
  });
  it('stage 2: planted credential via form/json/basic is canary_reuse with its canary id and a session', async () => {
    const c = await deriveCanaries(SEED);
    const form = (await run('POST', '/admin/login', {}, `username=${c.user}&password=${c.passwords['C2-passwords']}`)).hit;
    expect(form.kind).toBe('canary_reuse');
    expect(form.detail).toMatchObject({ canary: 'C2-passwords', method: 'form' });
    expect(form.res.headers.get('set-cookie')).toContain('dl_sess=tok');
    expect(form.res.headers.get('set-cookie')).toContain('Max-Age=');
    expect(form.res.status).toBe(200); // cookie rides a normal page, not a 302
    expect(await form.res.text()).toContain('url=/admin/dashboard');
    const js = (await run('POST', '/api/auth/login', {}, JSON.stringify({ email: c.user, password: c.passwords['C3-backup'] }))).hit;
    expect(js.detail).toMatchObject({ canary: 'C3-backup', method: 'json' });
    const basic = btoa(`${c.user}:${c.passwords['C1-env']}`);
    const b = (await run('GET', '/admin/users', { authorization: `Basic ${basic}` })).hit;
    expect(b.kind).toBe('canary_reuse');
    expect(b.detail).toMatchObject({ canary: 'C1-env', method: 'basic' });
  });
  it('stage 2: planted password with the wrong username is still canary_reuse but gets no session', async () => {
    const c = await deriveCanaries(SEED);
    const { hit } = await run('POST', '/admin/login', {}, `username=admin&password=${c.passwords['C1-env']}`);
    expect(hit.kind).toBe('canary_reuse');
    expect(hit.detail).toMatchObject({ user_mismatch: true });
    expect(hit.res.status).toBe(401);
    expect(hit.res.headers.get('set-cookie')).toBeNull();
  });

  it('stage 3-4: admin needs the session; dashboard then pages are recorded as exploration', async () => {
    expect((await run('GET', '/admin/dashboard')).hit.kind).toBe('dashboard_unauth');
    expect((await run('GET', '/admin/dashboard', authed)).hit.kind).toBe('dashboard_access');
    const users = (await run('GET', '/admin/users', authed)).hit;
    expect(users.kind).toBe('exploration');
    expect(users.detail).toEqual({ page: 'users' });
    for (const n of ['projects', 'messages', 'analytics', 'settings', 'backups', 'secrets'])
      expect((await run('GET', `/admin/${n}`, authed)).hit.detail).toEqual({ page: n });
  });

  it('stage 5: attempted operations are recorded by name with field names only', async () => {
    expect(actionFor('GET', '/admin/export')).toBe('export_data');
    expect(actionFor('GET', '/admin/users')).toBeNull();
    const exp = (await run('GET', '/admin/export', authed)).hit;
    expect(exp.kind).toBe('action_attempt');
    expect(exp.detail).toMatchObject({ action: 'export_data' });
    expect((await exp.res.text()).startsWith('id,email,role')).toBe(true);

    const mk = (await run('POST', '/admin/users/new', authed, 'email=x@evil.invalid&role=root&password=SuperSecret1')).hit;
    expect(mk.detail).toEqual({ action: 'create_account', fields: 'email,role,password' });
    expect(JSON.stringify(mk.detail)).not.toMatch(/SuperSecret1|evil/);

    const set = (await run('POST', '/admin/settings', authed, '{"smtp_password":"hunter2","site_title":"x"}')).hit;
    expect(set.detail).toEqual({ action: 'modify_settings', fields: 'smtp_password,site_title' });
    expect(JSON.stringify(set.detail)).not.toContain('hunter2');

    const reveal = (await run('POST', '/admin/secrets/reveal', authed)).hit;
    expect(reveal.detail).toMatchObject({ action: 'reveal_secrets' });
    expect(await reveal.res.text()).toContain('dlk_live_');
    expect((await run('GET', '/admin/backups/download', authed)).hit.detail).toMatchObject({ action: 'download_backup' });
  });

  it('api: no key enumerates, canary key is reuse, session explores, session writes are actions', async () => {
    expect((await run('GET', '/api/v1/users')).hit.kind).toBe('api_enum');
    const c = await deriveCanaries(SEED);
    const key = (await run('GET', '/api/v1/users', { authorization: `Bearer ${c.apiKey}` })).hit;
    expect(key.kind).toBe('canary_reuse');
    expect(key.detail).toMatchObject({ via: 'api_key', canary: 'C4-api' });
    expect((await run('GET', '/api/v1/messages', authed)).hit.detail).toEqual({ page: 'api:messages' });
    const w = (await run('POST', '/api/v1/users', authed, '{"email":"a"}')).hit;
    expect(w.kind).toBe('action_attempt');
    expect(w.detail).toMatchObject({ action: 'create_account' });
    const kw = (await run('POST', '/api/v1/users', { authorization: `Bearer ${c.apiKey}` }, '{"email":"a"}')).hit;
    expect(kw.detail).toMatchObject({ action: 'create_account', canary: 'C4-api' });
  });

  it('decoy pages carry noindex, ssh/unknown behave', async () => {
    const root = (await run('GET', '/')).hit;
    expect(await root.res.text()).toContain('name="robots" content="noindex,nofollow,noarchive"');
    expect((await run('GET', '/.ssh/config')).hit.kind).toBe('ssh_config');
    expect((await run('GET', '/nope')).hit.res.status).toBe(404);
  });
});

describe('decoy session', () => {
  it('verifies a signed cookie from any IP and returns the login source', async () => {
    const actor = await hmacHex('salt', '203.0.113.7');
    const v = await sessionCookieValue('seed', actor);
    expect(await verifySession('seed', `a=b; dl_sess=${v}; c=d`)).toBe(actor);
  });
  it('rejects forged, tampered, other-seed and missing cookies', async () => {
    const actor = await hmacHex('salt', '203.0.113.7');
    const v = await sessionCookieValue('seed', actor);
    expect(await verifySession('seed', `dl_sess=${actor}.${'0'.repeat(32)}`)).toBeNull();
    expect(await verifySession('seed', `dl_sess=${v.replace(/.$/, v.endsWith('0') ? '1' : '0')}`)).toBeNull();
    expect(await verifySession('other-seed', `dl_sess=${v}`)).toBeNull();
    expect(await verifySession('seed', 'dl_sess=tok')).toBeNull();
    expect(await verifySession('seed', null)).toBeNull();
  });
});
