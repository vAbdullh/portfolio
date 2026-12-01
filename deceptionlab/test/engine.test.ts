import { afterEach, describe, expect, it } from 'vitest';
import { BEGIN, END, classify, inferObjective, issueEligible, mergeBody, renderIssueSection, severityFor, type IncidentRow } from '../src/engine';
import { actionFor, deriveCanaries, handleTrap, isTrapPath, type TrapContext } from '../src/traps';
import { MIN_DWELL_MS, checkGate, formToken } from '../src/gate';
import { MAX_MESSAGE, sanitizeVisitorMessage, sendToDiscord, webhookConfigured } from '../src/relay';
import { preCookieValue, sessionCookieValue, verifyPre, verifySession } from '../src/session';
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
    expect(inferObjective({ ...none, actions: ['modify_credentials', 'reveal_secrets'] }, [])).toEqual([
      'Persistence / account takeover',
      'Credential harvesting',
    ]);
    expect(inferObjective({ ...none, actions: ['edit_project'] }, [])).toEqual(['Content tampering / defacement']);
    expect(inferObjective({ ...none, pages: ['secrets'] }, [])).toEqual(['Secret hunting']);
    expect(inferObjective({ ...none, pages: ['users'] }, [])).toEqual(['Account discovery']);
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
  const run = async (method: string, path: string, headers: Record<string, string> = {}, body = '', extra: Partial<TrapContext> = {}) => {
    const canaries = await deriveCanaries(SEED);
    return {
      c: canaries,
      hit: handleTrap({ method, path, headers: new Headers(headers), body, canaries, sessionToken: 'tok', authed: 'cookie' in headers, preToken: 'pre', formToken: 'ft', ...extra }),
    };
  };
  const OK = { ok: true, reasons: [] as string[] };
  const authed = { cookie: 'dl_sess=tok' };

  it('normalises paths', () => expect(normalizePath('//Admin/%4cogin/')).toBe('/admin/login'));
  it('only trap paths are answered; the portfolio is passed through', () => {
    for (const p of ['/', '/_next/static/chunks/a.js', '/favicon.png', '/logos/ibm.png', '/robots.txt', '/lab', '/lab/stats.json', '/lab-notes'])
      expect(isTrapPath(p)).toBe(false);
    for (const p of ['/.env', '/admin', '/admin/login', '/Admin/Users', '/api/v1/users', '/api/auth/login', '/backup.sql', '/.ssh/config'])
      expect(isTrapPath(p)).toBe(true);
    // removed because they read as obvious honeypot bait
    for (const p of ['/.aws/credentials', '/passwords.env', '/.git/config', '/.env.local', '/dump.sql', '/ssh_config',
      '/wp-login.php', '/wp-admin', '/phpmyadmin', '/administrator', '/admin.php', '/login', '/graphql', '/.ssh/authorized_keys'])
      expect(isTrapPath(p)).toBe(false);
  });

  it('canaries look like a real stack: no .invalid, realistic key, db url and jwt', async () => {
    const a = await deriveCanaries('s1');
    const b = await deriveCanaries('s2');
    expect(a.user).toBe('admin@abdullh.tech');
    expect(JSON.stringify(a)).not.toContain('.invalid');
    expect(a.dbPassword).not.toBe(b.dbPassword);
    expect(JSON.stringify(a)).not.toMatch(/re_[A-Za-z0-9]{8}_/); // no email-provider key: the site has no contact form
    expect(a.password).toMatch(/^[A-Z][a-z]+[#@!$%&][A-Z][a-z]+\d{4}$/); // derived fallback when no secret is set
    expect(a.dbUrl).toMatch(/^postgresql:\/\/portfolio_app:[A-Za-z0-9]{24}@pg-primary\.internal\.abdullh\.tech:5432\/portfolio$/);
    expect(a.jwtSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
  it('DECOY_PASSWORD overrides the planted password (kept out of git) and is the only one accepted', async () => {
    const c = await deriveCanaries('s3', 'D@$h1414!1');
    expect(c.password).toBe('D@$h1414!1');
    expect(c.password).not.toBe((await deriveCanaries('s3')).password);
  });

  it('stage 1: .env and backup.sql carry the SAME password; .env has proper comments', async () => {
    const env = await run('GET', '/.env');
    expect(env.hit.kind).toBe('file_discovery');
    expect(env.hit.detail).toMatchObject({ file: '/.env', planted: '.env' });
    const envTxt = await env.hit.res.text();
    expect(envTxt).toContain('DO NOT COMMIT THIS FILE');
    expect(envTxt).toContain('.gitignore');
    expect(envTxt).toContain('first deploy only');
    expect(envTxt).toContain('Change the password after the first login');
    expect(envTxt).toContain(`ADMIN_EMAIL=${env.c.user}`);
    expect(envTxt).toContain(`ADMIN_PASSWORD=${env.c.password}`);
    expect(envTxt).toContain(env.c.dbUrl);
    expect(envTxt).toContain(env.c.jwtSecret);
    expect(envTxt).not.toMatch(/RESEND|contact form|API_KEY/);
    const bak = await run('GET', '/backup.sql');
    expect(bak.hit.kind).toBe('backup_discovery');
    expect(bak.hit.detail).toMatchObject({ planted: 'backup.sql' });
    const sql = await bak.hit.res.text();
    expect(sql).toContain(bak.c.password);
    expect(sql).toContain(bak.c.user);
    expect(sql).toContain('PostgreSQL database dump');
    expect(sql).toContain('pg_dump version');
    expect(sql).toContain('Protothon');
  });
  it('stage 1: the ssh file reads like a real, slightly messy personal config', async () => {
    const { hit } = await run('GET', '/.ssh/config');
    expect(hit.kind).toBe('ssh_config');
    const txt = await hit.res.text();
    expect(txt).not.toMatch(/AI generated|review before use|fixing bugs/i);
    expect(txt).toContain('# use the root device key for now');
    expect(txt).toContain('# TODO: update this for the new deploy key');
    expect(txt).toContain('# bug: tunnel drops');
    expect(txt).toContain('ServerAliveInterval 30');
    expect(txt).toContain('ssh.abdullh.tech');
    expect(txt).not.toContain('.invalid');
  });

  it('stage 2: wrong login is an attempt; password never stored, method and gate recorded', async () => {
    const { hit } = await run('POST', '/admin/login', {}, 'username=root&password=hunter2', { gate: OK });
    expect(hit.kind).toBe('login_attempt');
    expect(hit.detail).toEqual({ via: 'admin_login', method: 'form', user: 'root', pass_len: 7, gate: 'passed' });
    expect(JSON.stringify(hit.detail)).not.toContain('hunter2');
    expect(await hit.res.text()).toContain('Invalid email or password.');
  });
  it('stage 2: correct credentials + passed human gate -> canary_reuse, pre-session cookie only, forward to step 2', async () => {
    const c = await deriveCanaries(SEED);
    const { hit } = await run('POST', '/admin/login', {}, `username=${c.user}&password=${encodeURIComponent(c.password)}`, { gate: OK });
    expect(hit.kind).toBe('canary_reuse');
    expect(hit.detail).toMatchObject({ canary: 'C1-creds', method: 'form', gate: 'passed' });
    const ck = hit.res.headers.get('set-cookie') ?? '';
    expect(ck).toContain('dl_pre=pre');
    expect(ck).not.toContain('dl_sess'); // no admin session yet
    expect(ck).toContain('Max-Age=600');
    expect(hit.res.status).toBe(200); // cookie rides a normal page, not a 302
    expect(await hit.res.text()).toContain('url=/admin/verify');
  });
  it('stage 2: correct credentials but FAILED human gate -> still recorded as canary_reuse, but nothing is granted', async () => {
    const c = await deriveCanaries(SEED);
    const gate = { ok: false, reasons: ['dwell', 'turnstile'] };
    const { hit } = await run('POST', '/admin/login', {}, `username=${c.user}&password=${encodeURIComponent(c.password)}`, { gate });
    expect(hit.kind).toBe('canary_reuse');
    expect(hit.detail).toMatchObject({ canary: 'C1-creds', gate: 'failed', reasons: 'dwell,turnstile' });
    expect(hit.res.status).toBe(401);
    expect(hit.res.headers.get('set-cookie')).toBeNull();
    expect(await hit.res.text()).toContain('Verification failed. Please try again.');
    // a form post that never ran through gate checks at all fails too
    const none = (await run('POST', '/admin/login', {}, `username=${c.user}&password=${encodeURIComponent(c.password)}`)).hit;
    expect(none.res.headers.get('set-cookie')).toBeNull();
    expect(none.detail).toMatchObject({ gate: 'failed', reasons: 'token' });
  });
  it('stage 2: JSON and Basic logins can never pass the human gate (scripts get nothing, but the canary is recorded)', async () => {
    const c = await deriveCanaries(SEED);
    const js = (await run('POST', '/api/auth/login', {}, JSON.stringify({ email: c.user, password: c.password }))).hit;
    expect(js.kind).toBe('canary_reuse');
    expect(js.detail).toMatchObject({ canary: 'C1-creds', method: 'json', gate: 'failed', reasons: 'no_browser' });
    expect(js.res.status).toBe(401);
    expect(js.res.headers.get('set-cookie')).toBeNull();
    const b = (await run('GET', '/admin/users', { authorization: `Basic ${btoa(`${c.user}:${c.password}`)}` })).hit;
    expect(b.kind).toBe('canary_reuse');
    expect(b.detail).toMatchObject({ method: 'basic', gate: 'failed' });
    expect(b.res.status).toBe(401);
    expect(b.res.headers.get('set-cookie')).toBeNull();
  });
  it('stage 2: the special-character password works through a real form post', async () => {
    const c = await deriveCanaries('s4', 'D@$h1414!1');
    const body = new URLSearchParams({ username: c.user, password: 'D@$h1414!1' }).toString();
    const hit = handleTrap({ method: 'POST', path: '/admin/login', headers: new Headers(), body, canaries: c, sessionToken: 'tok', authed: false, preToken: 'pre', gate: OK });
    expect(hit.kind).toBe('canary_reuse');
    expect(hit.res.headers.get('set-cookie')).toContain('dl_pre=');
  });
  it('stage 2: planted password with the wrong username is still canary_reuse but gets no session', async () => {
    const c = await deriveCanaries(SEED);
    const { hit } = await run('POST', '/admin/login', {}, `username=root&password=${encodeURIComponent(c.password)}`, { gate: OK });
    expect(hit.kind).toBe('canary_reuse');
    expect(hit.detail).toMatchObject({ user_mismatch: true });
    expect(hit.res.status).toBe(401);
    expect(hit.res.headers.get('set-cookie')).toBeNull();
  });

  it('stage 2b: "trust this device" needs the pre-session cookie, and a passed gate mints the real session', async () => {
    const un = (await run('GET', '/admin/verify')).hit;
    expect(un.kind).toBe('dashboard_unauth');
    expect(un.res.status).toBe(302);
    const view = (await run('GET', '/admin/verify', {}, '', { preAuthed: true })).hit;
    expect(view.kind).toBe('human_check');
    expect(view.detail).toEqual({ step: 'view' });
    const html = await view.res.text();
    expect(html).toContain('Trust this device');
    expect(html).toContain('/admin/verify/confirm');
    expect((await run('POST', '/admin/verify/confirm', {}, '{}', { gate: OK })).hit.res.status).toBe(401); // no pre cookie
    const bad = (await run('POST', '/admin/verify/confirm', {}, '{}', { preAuthed: true, gate: { ok: false, reasons: ['click'] } })).hit;
    expect(bad.detail).toEqual({ step: 'failed', reasons: 'click' });
    expect(bad.res.status).toBe(403);
    expect(bad.res.headers.get('set-cookie')).toBeNull();
    const ok = (await run('POST', '/admin/verify/confirm', {}, '{}', { preAuthed: true, gate: OK })).hit;
    expect(ok.detail).toEqual({ step: 'confirmed' });
    expect(ok.res.headers.get('set-cookie')).toContain('dl_sess=tok');
    expect((await ok.res.json()) as object).toEqual({ ok: true, redirect: '/admin/dashboard' });
    // the admin itself still needs the real session, not the pre cookie
    expect((await run('GET', '/admin/dashboard', {}, '', { preAuthed: true })).hit.kind).toBe('dashboard_unauth');
  });

  it('login page carries the gate: signed token, honeypot, click flag, Turnstile widget and paste-friendly JS', async () => {
    const page = await (await run('GET', '/admin', {}, '', { formToken: '1700000000000.abc', siteKey: '0xSITEKEY' })).hit.res.text();
    expect(page).toContain('name="t" value="1700000000000.abc"');
    expect(page).toContain('name="ck"');
    expect(page).toContain('name="website"');
    expect(page).toContain('class="cf-turnstile" data-sitekey="0xSITEKEY"');
    expect(page).toContain('challenges.cloudflare.com/turnstile/v0/api.js');
    for (const ev of ['paste', 'input', 'keydown', 'pointerdown', 'touchstart']) expect(page).toContain(`'${ev}'`);
    expect(page).toContain('e.isTrusted');
    expect(page).not.toContain('onpaste'); // nothing blocks pasting
    const noKey = await (await run('GET', '/admin')).hit.res.text();
    expect(noKey).not.toContain('cf-turnstile');
  });

  it('stage 3-4: admin needs the session; the portfolio-themed pages are recorded as exploration', async () => {
    expect((await run('GET', '/admin/dashboard')).hit.kind).toBe('dashboard_unauth');
    expect((await run('GET', '/admin/dashboard', authed)).hit.kind).toBe('dashboard_access');
    for (const n of ['projects', 'users', 'secrets']) {
      const h = (await run('GET', `/admin/${n}`, authed)).hit;
      expect(h.kind).toBe('exploration');
      expect(h.detail).toEqual({ page: n });
    }
    // removed pages are not part of this admin any more
    for (const n of ['messages', 'analytics', 'settings', 'backups'])
      expect((await run('GET', `/admin/${n}`, authed)).hit.res.status).toBe(404);
  });
  it('decoy admin is themed like the portfolio and manages its real projects and credentials', async () => {
    const proj = await (await run('GET', '/admin/projects', authed)).hit.res.text();
    expect(proj).toContain('Protothon');
    expect(proj).toContain('https://protothon.info/');
    expect(proj).toContain('RoboCup Website');
    expect(proj).toContain('https://robocup.abdullh.tech/');
    expect(proj).toContain('#483D8B');
    expect(proj).toContain('Pixelify Sans');
    expect(proj).not.toContain('.invalid');
    const users = await (await run('GET', '/admin/users', authed)).hit.res.text();
    expect(users).toContain('admin@abdullh.tech');
    expect(users).toContain('name="password"');
    const sec = await (await run('GET', '/admin/secrets', authed)).hit.res.text();
    for (const k of ['DATABASE_URL', 'SERVER_IP', 'SSH_PRIVATE_KEY', 'PHONE']) expect(sec).toContain(k);
    expect(sec).toContain('href="/admin/secrets/reveal"');
    const c = await deriveCanaries(SEED);
    expect(sec).not.toContain(c.dbPassword); // UI only: values are masked and never revealed
    expect(sec).not.toContain(c.jwtSecret);
    expect(sec).toContain('•••.•••.•••.•••');
  });

  it('stage 5: attempted operations are recorded by name with field names only', async () => {
    expect(actionFor('GET', '/admin/export')).toBe('export_data');
    expect(actionFor('GET', '/admin/users')).toBeNull();
    expect(actionFor('POST', '/admin/users/1')).toBe('modify_credentials');
    expect(actionFor('POST', '/admin/users/new')).toBe('create_account');
    expect(actionFor('POST', '/admin/projects/2')).toBe('edit_project');
    expect(actionFor('POST', '/admin/projects/2/delete')).toBe('delete_project');
    expect(actionFor('POST', '/admin/projects/new')).toBe('create_project');
    expect(actionFor('DELETE', '/api/v1/projects/1')).toBe('delete_project');

    const exp = (await run('GET', '/admin/export', authed)).hit;
    expect(exp.kind).toBe('action_attempt');
    expect(exp.detail).toMatchObject({ action: 'export_data' });
    expect((await exp.res.text()).startsWith('id,name,link')).toBe(true);

    const cred = (await run('POST', '/admin/users/1', authed, 'email=me%40evil.test&password=SuperSecret1')).hit;
    expect(cred.detail).toEqual({ action: 'modify_credentials', fields: 'email,password' });
    expect(JSON.stringify(cred.detail)).not.toMatch(/SuperSecret1|evil/);

    const edit = (await run('POST', '/admin/projects/1', authed, 'name=Hacked&link=http%3A%2F%2Fevil.test')).hit;
    expect(edit.detail).toEqual({ action: 'edit_project', fields: 'name,link' });
    expect(JSON.stringify(edit.detail)).not.toMatch(/Hacked|evil/);

  });

  describe('reveal secrets', () => {
    const form = (confirm: string) => new URLSearchParams({ confirm, website: '', t: 'x', ck: '1.2000' }).toString();
    const MSG = 'Thanks for the visit. Next time, kiss the firewall goodbye.';

    it('GET shows the "are you sure" page with Turnstile and a type-to-confirm input; nothing is revealed', async () => {
      const { hit, c } = await run('GET', '/admin/secrets/reveal', authed, '', { formToken: '1700000000000.abc', siteKey: '0xSITEKEY' });
      expect(hit.kind).toBe('exploration');
      expect(hit.detail).toEqual({ page: 'secrets/reveal' });
      const html = await hit.res.text();
      expect(html).toContain('Are you sure you want to reveal the secrets?');
      expect(html).toContain('REVEAL SECRETS');
      expect(html).toContain('name="confirm"');
      expect(html).toContain('class="cf-turnstile" data-sitekey="0xSITEKEY"');
      expect(html).toContain('name="t" value="1700000000000.abc"');
      expect(html).toContain('id="go" disabled');
      expect(html).not.toContain(MSG);
      expect(html).not.toContain(c.dbPassword);
    });
    it('POST with a passed gate and the right phrase shows the funny message (and still no secrets)', async () => {
      for (const typed of ['REVEAL SECRETS', 'reveal secrets', '  Reveal Secrets  ']) {
        const { hit, c } = await run('POST', '/admin/secrets/reveal', authed, form(typed), { gate: OK });
        expect(hit.kind).toBe('action_attempt');
        expect(hit.detail).toMatchObject({ action: 'reveal_secrets', confirmed: true, phrase_ok: true, gate: 'passed' });
        expect(hit.res.status).toBe(200);
        const html = await hit.res.text();
        expect(html).toContain(MSG);
        for (const secret of [c.dbPassword, c.dbUrl, c.jwtSecret, c.password]) expect(html).not.toContain(secret);
      }
    });
    it('wrong phrase or failed gate: back to the confirmation page, recorded, no message', async () => {
      const wrong = (await run('POST', '/admin/secrets/reveal', authed, form('please'), { gate: OK })).hit;
      expect(wrong.detail).toMatchObject({ confirmed: false, phrase_ok: false, gate: 'passed' });
      expect(wrong.res.status).toBe(400);
      const wt = await wrong.res.text();
      expect(wt).toContain('The text does not match');
      expect(wt).not.toContain(MSG);
      const bad = (await run('POST', '/admin/secrets/reveal', authed, form('REVEAL SECRETS'), { gate: { ok: false, reasons: ['turnstile'] } })).hit;
      expect(bad.detail).toMatchObject({ confirmed: false, phrase_ok: true, gate: 'failed', reasons: 'turnstile' });
      expect(bad.res.status).toBe(403);
      const bt = await bad.res.text();
      expect(bt).toContain('Verification failed');
      expect(bt).not.toContain(MSG);
      const nogate = (await run('POST', '/admin/secrets/reveal', authed, form('REVEAL SECRETS'))).hit; // a script: no gate at all
      expect(nogate.res.status).toBe(403);
    });
    it('only the typed phrase is judged: the typed text itself is never stored, only field names', async () => {
      const { hit } = await run('POST', '/admin/secrets/reveal', authed, form('REVEAL SECRETS'), { gate: OK });
      expect(JSON.stringify(hit.detail)).not.toContain('REVEAL SECRETS');
      expect(String((hit.detail as Record<string, unknown>).fields)).toContain('confirm');
    });
    it('needs the decoy session like every admin page', async () => {
      expect((await run('POST', '/admin/secrets/reveal', {}, form('REVEAL SECRETS'), { gate: OK })).hit.kind).toBe('dashboard_unauth');
      expect((await run('GET', '/admin/secrets/reveal')).hit.kind).toBe('dashboard_unauth');
    });
  });

  it('api: no session enumerates, a session explores and writes are actions; a bearer key opens nothing', async () => {
    const un = (await run('GET', '/api/v1/users')).hit;
    expect(un.kind).toBe('api_enum');
    expect(un.res.status).toBe(401);
    expect((await run('GET', '/api/v1/users', { authorization: 'Bearer re_abcdefgh_abcdefghijklmnopqrstuvwx' })).hit.kind).toBe('api_enum');
    expect((await run('GET', '/api/v1/projects', authed)).hit.detail).toEqual({ page: 'api:projects' });
    const w = (await run('POST', '/api/v1/users/new', authed, '{"email":"a"}')).hit;
    expect(w.kind).toBe('action_attempt');
    expect(w.detail).toMatchObject({ action: 'create_account' });
  });

  it('decoy pages carry noindex; ssh and unknown behave', async () => {
    const login = (await run('GET', '/admin')).hit;
    expect(await login.res.text()).toContain('name="robots" content="noindex,nofollow,noarchive"');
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

describe('human gate', () => {
  const env = { CANARY_SEED: 'seed', TURNSTILE_SECRET: undefined as string | undefined };
  const NOW = 1_800_000_000_000;
  const good = async () => ({ t: await formToken('seed', NOW - 3000), ck: '1.2500', hp: '' });
  const realFetch = globalThis.fetch;
  const mockTurnstile = (success: boolean | 'throw') => {
    globalThis.fetch = (async () => {
      if (success === 'throw') throw new Error('network');
      return new Response(JSON.stringify({ success }), { status: 200 });
    }) as typeof fetch;
  };
  afterEach(() => { globalThis.fetch = realFetch; });

  it('passes a normal human submit (paste then click, a few seconds on the page)', async () => {
    expect(await checkGate(env, await good(), NOW, '1.1.1.1', { turnstile: true })).toEqual({ ok: true, reasons: [] });
  });
  it('rejects instant submits, stale/forged/missing tokens, honeypot and untrusted or missing clicks', async () => {
    const g = await good();
    expect((await checkGate(env, { ...g, t: await formToken('seed', NOW - (MIN_DWELL_MS - 100)) }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['dwell']);
    expect((await checkGate(env, { ...g, t: await formToken('seed', NOW - 31 * 60_000) }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['dwell']);
    expect((await checkGate(env, { ...g, t: '1799999990000.' + '0'.repeat(32) }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['token']);
    expect((await checkGate(env, { ...g, t: undefined }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['token']);
    expect((await checkGate(env, { ...g, hp: 'http://spam' }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['honeypot']);
    expect((await checkGate(env, { ...g, ck: '0.2500' }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['click']);
    expect((await checkGate(env, { ...g, ck: '' }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['click']);
    expect((await checkGate(env, { ...g, ck: '1.abc' }, NOW, 'ip', { turnstile: false })).reasons).toEqual(['click']);
    expect((await checkGate(env, {}, NOW, 'ip', { turnstile: false })).reasons).toEqual(['token', 'click']);
  });
  it('token signed with another seed is rejected', async () => {
    const g = { ...(await good()), t: await formToken('other-seed', NOW - 3000) };
    expect((await checkGate(env, g, NOW, 'ip', { turnstile: false })).reasons).toEqual(['token']);
  });
  it('Turnstile: skipped without a secret; required, verified and fail-closed with one', async () => {
    const g = await good();
    const withSecret = { ...env, TURNSTILE_SECRET: 'sekret' };
    expect((await checkGate(env, g, NOW, 'ip', { turnstile: true })).ok).toBe(true); // not configured -> skipped
    expect((await checkGate(withSecret, g, NOW, 'ip', { turnstile: true })).reasons).toEqual(['turnstile']); // no token
    mockTurnstile(true);
    expect((await checkGate(withSecret, { ...g, turnstile: 'tok' }, NOW, 'ip', { turnstile: true })).ok).toBe(true);
    mockTurnstile(false);
    expect((await checkGate(withSecret, { ...g, turnstile: 'tok' }, NOW, 'ip', { turnstile: true })).reasons).toEqual(['turnstile']);
    mockTurnstile('throw');
    expect((await checkGate(withSecret, { ...g, turnstile: 'tok' }, NOW, 'ip', { turnstile: true })).reasons).toEqual(['turnstile_error']);
    mockTurnstile(true);
    expect((await checkGate(withSecret, g, NOW, 'ip', { turnstile: false })).ok).toBe(true); // device-trust click: no widget
  });
});

describe('pre-session cookie', () => {
  it('verifies, expires after 10 minutes and rejects forgeries', async () => {
    const actor = await hmacHex('salt', '203.0.113.7');
    const now = 1_800_000_000_000;
    const v = await preCookieValue('seed', actor, now);
    expect(await verifyPre('seed', `x=1; dl_pre=${v}`, now + 60_000)).toBe(actor);
    expect(await verifyPre('seed', `dl_pre=${v}`, now + 601_000)).toBeNull();
    expect(await verifyPre('other', `dl_pre=${v}`, now + 1000)).toBeNull();
    expect(await verifyPre('seed', `dl_pre=${v.replace(/.$/, v.endsWith('0') ? '1' : '0')}`, now + 1000)).toBeNull();
    expect(await verifyPre('seed', null, now)).toBeNull();
    // the pre cookie can never act as the real session cookie
    expect(await verifySession('seed', `dl_sess=${v}`)).toBeNull();
    expect(await verifySession('seed', `dl_pre=${v}`)).toBeNull();
    // and the real session is not a pre cookie
    expect(await verifyPre('seed', `dl_pre=${await sessionCookieValue('seed', actor)}`, now)).toBeNull();
  });
});

describe('visitor message relay', () => {
  const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcDEF-_ghi';
  const NOTE = 'Thanks for the visit. Next time, kiss the firewall goodbye.';
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  const OK = { ok: true, reasons: [] as string[] };
  const authed = { cookie: 'dl_sess=tok' };
  const send = async (message: string, extra: Partial<TrapContext> = {}) => {
    const canaries = await deriveCanaries('seed');
    const body = new URLSearchParams({ message, website: '', t: 'x', ck: '1.2000' }).toString();
    return handleTrap({ method: 'POST', path: '/admin/secrets/message', headers: new Headers(authed), body, canaries, sessionToken: 'tok', authed: true, gate: OK, canMessage: true, messageQuotaOk: true, ...extra });
  };

  it('sanitises: no pings are neutralised by the sender, links defanged, code fences and bidi/control chars removed, length capped', () => {
    expect(sanitizeVisitorMessage('visit https://evil.test and HTTP://x.test')).toBe('visit hxxps://evil.test and hxxp://x.test');
    expect(sanitizeVisitorMessage('```@everyone``` `x`')).toBe("'''@everyone''' 'x'");
    expect(sanitizeVisitorMessage('a‮b\u0007c\r\n\n\n\n\nd')).toBe('abc\n\nd');
    expect(sanitizeVisitorMessage('   ')).toBe('');
    expect([...sanitizeVisitorMessage('é'.repeat(1000))].length).toBe(MAX_MESSAGE);
    expect(sanitizeVisitorMessage('مرحبا 👋')).toBe('مرحبا 👋'); // real text is kept
  });
  it('only accepts a real discord webhook url', () => {
    expect(webhookConfigured({ DISCORD_WEBHOOK_URL: HOOK })).toBe(true);
    for (const bad of [undefined, '', 'http://discord.com/api/webhooks/1/a', 'https://evil.test/api/webhooks/1/a', 'https://discord.com.evil.test/api/webhooks/1/a', 'https://discord.com/api/webhooks/x/a'])
      expect(webhookConfigured({ DISCORD_WEBHOOK_URL: bad })).toBe(false);
  });
  it('sends a code-blocked message with no pings, no embeds and NO IP', async () => {
    let seen: { url: string; body: any } | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => { seen = { url, body: JSON.parse(String(init.body)) }; return new Response(null, { status: 204 }); }) as typeof fetch;
    const db = { prepare: () => ({ bind: () => ({ first: async () => ({ severity: 'CRITICAL', country: 'SA' }) }) }) } as any;
    expect(await sendToDiscord({ DISCORD_WEBHOOK_URL: HOOK, DB: db }, 59, 'hello admin')).toBe(true);
    expect(seen!.url).toBe(HOOK);
    expect(seen!.body.allowed_mentions).toEqual({ parse: [] });
    expect(seen!.body.flags).toBe(4);
    expect(seen!.body.content).toContain('HP-59 · CRITICAL · SA');
    expect(seen!.body.content).toContain('```\nhello admin\n```');
    expect(JSON.stringify(seen!.body)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });
  it('send failures never throw and an unset webhook sends nothing', async () => {
    globalThis.fetch = (async () => { throw new Error('down'); }) as typeof fetch;
    const db = { prepare: () => ({ bind: () => ({ first: async () => null }) }) } as any;
    expect(await sendToDiscord({ DISCORD_WEBHOOK_URL: HOOK, DB: db }, 1, 'x')).toBe(false);
    let called = false;
    globalThis.fetch = (async () => { called = true; return new Response(null, { status: 204 }); }) as typeof fetch;
    expect(await sendToDiscord({ DB: db }, 1, 'x')).toBe(false);
    expect(called).toBe(false);
  });

  it('the form is offered only once the webhook exists', async () => {
    const canaries = await deriveCanaries('seed');
    const form = new URLSearchParams({ confirm: 'REVEAL SECRETS', website: '', t: 'x', ck: '1.2000' }).toString();
    const ctx = { method: 'POST', path: '/admin/secrets/reveal', headers: new Headers(authed), body: form, canaries, sessionToken: 'tok', authed: true, gate: OK };
    const off = await handleTrap({ ...ctx, canMessage: false }).res.text();
    expect(off).toContain(NOTE);
    expect(off).not.toContain('Tell the admin');
    const on = await handleTrap({ ...ctx, canMessage: true, formToken: 'ft' }).res.text();
    expect(on).toContain('Got something to say? Tell the admin.');
    expect(on).toContain('action="/admin/secrets/message"');
    expect(on).toContain('maxlength="300"');
  });
  it('a gated message is relayed (sanitised), recorded by length only, and the page confirms', async () => {
    const hit = await send('hello https://x.test `hi`');
    expect(hit.kind).toBe('message_sent');
    expect(hit.relay).toBe("hello hxxps://x.test 'hi'");
    expect(hit.detail).toEqual({ action: 'send_message', msg_len: "hello hxxps://x.test 'hi'".length });
    expect(JSON.stringify(hit.detail)).not.toContain('hello');
    expect(await hit.res.text()).toContain('Message sent.');
  });
  it('failed gate, quota exhausted, empty text, wrong method or webhook off: nothing is relayed', async () => {
    const bad = await send('hi', { gate: { ok: false, reasons: ['dwell'] } });
    expect(bad.relay).toBeUndefined();
    expect(bad.res.status).toBe(403);
    expect(bad.detail).toEqual({ step: 'message_failed', reasons: 'dwell' });
    const limit = await send('hi', { messageQuotaOk: false });
    expect(limit.relay).toBeUndefined();
    expect(limit.res.status).toBe(429);
    const empty = await send('   ');
    expect(empty.relay).toBeUndefined();
    expect(empty.res.status).toBe(400);
    const off = await send('hi', { canMessage: false });
    expect(off.relay).toBeUndefined();
    expect(off.res.status).toBe(404);
    const noSession = await send('hi', { authed: false });
    expect(noSession.kind).toBe('dashboard_unauth');
    expect(noSession.relay).toBeUndefined();
  });
});
