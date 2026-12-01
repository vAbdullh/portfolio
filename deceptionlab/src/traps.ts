import { CANARY_CREDS, type Canaries, canaryForPassword } from './canaries';
import { PAGE_NAMES, PROJECTS, REVEAL_MESSAGES, REVEAL_PHRASE, adminPage, datasetFor, loginPage, page, revealConfirmPage, revealResultPage, verifyPage } from './decoy';
import type { Gate } from './gate';
import { sanitizeVisitorMessage } from './relay';
import type { Kind } from './engine';
import { clean, normalizePath } from './util';

export { deriveCanaries } from './canaries';
export type { Canaries } from './canaries';

export interface TrapContext {
  method: string;
  path: string; // raw path
  headers: Headers;
  body: string; // already size-capped
  canaries: Canaries;
  sessionToken: string; // decoy session cookie value to issue after a canary login (signed, see index.ts)
  authed: boolean; // request carried a valid decoy session
  preAuthed?: boolean; // request carried a valid pre-session cookie (password + human gate passed, device not yet trusted)
  preToken?: string; // pre-session cookie value to issue after a passed login
  formToken?: string; // signed page-render timestamp embedded in forms
  siteKey?: string; // Turnstile site key
  gate?: Gate; // human-gate verdict for a login / device-trust POST, computed in index.ts
  canMessage?: boolean; // the Discord webhook secret exists, so the message form is offered
  messageQuotaOk?: boolean; // computed in index.ts for the message POST
}

export type Detail = Record<string, string | number | boolean>;

export interface TrapHit {
  kind: Kind;
  detail?: Detail;
  res: Response;
  relay?: string; // sanitised visitor message for index.ts to forward to Discord
}

const NOSTORE = { 'cache-control': 'no-store' };
const text = (body: string, status = 200, type = 'text/plain; charset=utf-8', extra: HeadersInit = {}) =>
  new Response(body, { status, headers: { 'content-type': type, ...NOSTORE, ...extra } });
const json = (data: unknown, status = 200, extra: HeadersInit = {}) =>
  text(JSON.stringify(data), status, 'application/json', extra);
const html = (body: string, status = 200, extra: HeadersInit = {}) =>
  text(body, status, 'text/html; charset=utf-8', extra);
const redirect = (to: string, extra: HeadersInit = {}) =>
  new Response(null, { status: 302, headers: { location: to, ...NOSTORE, ...extra } });

// Deliberately minimal: a real portfolio would not answer wp-login.php, phpmyadmin, /administrator, /login and
// friends side by side. One admin entry point and one JSON login are enough to look like a custom back office.
const LOGIN_PATHS = new Set(['/admin', '/admin/login']);
const JSON_LOGIN_PATHS = new Set(['/api/auth/login']);
// Deliberately few: a real site would not expose a dozen look-alike files.
const CRED_FILES = new Set(['/.env']);
const BACKUP_FILES = new Set(['/backup.sql']);
const SSH_FILES = new Set(['/.ssh/config']);

/** The credential-bearing decoy files: reading one is recorded as `planted` so issues show which were fetched. */
const plantedIn = (path: string): string | null => (path === '/.env' ? '.env' : null);

function credsFor(_path: string, c: Canaries): string {
  return [
    '# Production environment variables',
    '# DO NOT COMMIT THIS FILE - keep it out of version control (it must be listed in .gitignore).',
    '',
    'NODE_ENV=production',
    'NEXT_PUBLIC_SITE_URL=https://abdullh.tech',
    '',
    '# Database',
    `DATABASE_URL=${c.dbUrl}`,
    '',
    '# Auth',
    `JWT_SECRET=${c.jwtSecret}`,
    '',
    '# Initial admin credentials - used for the first deploy only.',
    '# Change the password after the first login.',
    `ADMIN_EMAIL=${c.user}`,
    `ADMIN_PASSWORD=${c.password}`,
    '',
  ].join('\n');
}

const backupSql = (c: Canaries) => `--
-- PostgreSQL database dump
--

-- Dumped from database version 16.4
-- Dumped by pg_dump version 16.4

CREATE TABLE public.users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT DEFAULT 'admin');
INSERT INTO public.users (email, password, role) VALUES ('${c.user}', '${c.password}', 'admin');

CREATE TABLE public.projects (id SERIAL PRIMARY KEY, name TEXT, link TEXT);
${PROJECTS.map((p) => `INSERT INTO public.projects (name, link) VALUES ('${p.name}', '${p.link}');`).join('\n')}

--
-- PostgreSQL database dump complete
--
`;

const SSH_CONFIG = `# Server access for abdullh.tech

Host prod
  HostName ssh.abdullh.tech
  User deploy
  Port 22
  IdentityFile ~/.ssh/id_ed25519   # use the root device key for now

# TODO: update this for the new deploy key, the old one keeps failing
Host db
  HostName pg-primary.internal.abdullh.tech
  User postgres
  ProxyJump prod   # bug: tunnel drops after a few minutes, update this once keepalive is fixed
  ServerAliveInterval 30
`;

function parseForm(body: string): URLSearchParams {
  try {
    return new URLSearchParams(body);
  } catch {
    return new URLSearchParams();
  }
}

/** Names of submitted fields only: values (which may be real secrets) are never kept. */
function fieldNames(body: string): string {
  let names: string[] = [];
  const t = body.trim();
  if (t.startsWith('{')) {
    try {
      names = Object.keys(JSON.parse(t));
    } catch {
      /* ignore */
    }
  } else if (t) {
    names = [...new Set([...parseForm(t).keys()])];
  }
  return clean(names.slice(0, 12).join(','), 120);
}

type LoginMethod = 'form' | 'json' | 'basic';

const GATE_FAIL_MSG = 'Verification failed. Please try again.';

/**
 * Stage 2. A correct credential is only half the story: it must come from a browser that passed the human gate.
 * Scripts (JSON, Basic, form posts without the page's JS/Turnstile) are recorded - the canary still fired - but get nothing.
 * A passed login grants a pre-session cookie only; the real session comes after the "trust this device" click.
 */
function attemptLogin(ctx: TrapContext, user: string, pass: string, method: LoginMethod): { hit: TrapHit; ok: boolean } {
  const c = ctx.canaries;
  const canary = canaryForPassword(c, pass);
  const via = method === 'form' ? 'admin_login' : `${method}_login`;
  const gate: Gate = method === 'form' ? (ctx.gate ?? { ok: false, reasons: ['token'] }) : { ok: false, reasons: ['no_browser'] };
  const gateDetail: Detail = gate.ok ? { gate: 'passed' } : { gate: 'failed', reasons: gate.reasons.join(',') };
  const page_ = { formToken: ctx.formToken, siteKey: ctx.siteKey };

  const reject = (gateFailure: boolean): Response =>
    method === 'json'
      ? json({ error: 'invalid credentials' }, 401)
      : method === 'basic'
        ? text('Unauthorized', 401, 'text/plain; charset=utf-8', { 'www-authenticate': 'Basic realm="Admin"' })
        : html(loginPage(gateFailure ? GATE_FAIL_MSG : 'Invalid email or password.', page_), 401);

  if (canary && user.toLowerCase() === c.user) {
    const detail: Detail = { via, method, canary, user: clean(user, 64), ...gateDetail };
    if (!gate.ok) return { ok: false, hit: { kind: 'canary_reuse', detail, res: reject(true) } };
    const cookie = `dl_pre=${ctx.preToken ?? ''}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`;
    // A normal 200 page carries the cookie (some mobile browsers drop cookies set on a 302), then forwards to step 2.
    const res = html(
      page(
        'Signing in',
        '<div class="box"><p>Signing in&hellip; <a href="/admin/verify">Continue</a></p></div><meta http-equiv="refresh" content="0;url=/admin/verify">',
      ),
      200,
      { 'set-cookie': cookie },
    );
    return { ok: true, hit: { kind: 'canary_reuse', detail, res } };
  }

  const form: Detail = method === 'form' ? gateDetail : {};
  if (canary) {
    // A planted password with the wrong username is still proof the leaked file was read.
    return { ok: false, hit: { kind: 'canary_reuse', detail: { via, method, canary, user: clean(user, 64), user_mismatch: true, ...form }, res: reject(false) } };
  }
  // Password is never stored (humans mistype real ones); only its length.
  return { ok: false, hit: { kind: 'login_attempt', detail: { via, method, user: clean(user, 64), pass_len: pass.length, ...form }, res: reject(false) } };
}

function basicCreds(headers: Headers): { user: string; pass: string } | null {
  const m = /^basic\s+(.+)$/i.exec(headers.get('authorization') ?? '');
  if (!m) return null;
  try {
    const raw = atob(m[1]);
    const i = raw.indexOf(':');
    return i < 0 ? null : { user: raw.slice(0, i), pass: raw.slice(i + 1) };
  } catch {
    return null;
  }
}

/** Stage 5: attempted operations. Nothing real happens; we only note what was tried. */
export function actionFor(method: string, p: string): string | null {
  const write = method !== 'GET' && method !== 'HEAD';
  const area = '^\\/(admin|api\\/v1)';
  const re = (tail: string) => new RegExp(area + tail);
  if (re('\\/export').test(p)) return 'export_data';
  if (p.startsWith('/admin/secrets/reveal')) return 'reveal_secrets';
  if (write && re('\\/users\\/new$').test(p)) return 'create_account';
  if (method === 'DELETE' && re('\\/users\\/[\\w-]+').test(p)) return 'delete_account';
  if (write && re('\\/users\\/[\\w-]+').test(p)) return 'modify_credentials';
  if (write && re('\\/users$').test(p)) return 'create_account';
  if (write && re('\\/projects\\/new$').test(p)) return 'create_project';
  if ((write && re('\\/projects\\/[\\w-]+\\/delete$').test(p)) || (method === 'DELETE' && re('\\/projects\\/[\\w-]+').test(p)))
    return 'delete_project';
  if (write && re('\\/projects\\/[\\w-]+').test(p)) return 'edit_project';
  if (write && re('\\/projects$').test(p)) return 'create_project';
  if (write && re('\\/upload').test(p)) return 'upload_file';
  if (write && (p.startsWith('/admin/') || p.startsWith('/api/v1/'))) return 'other_write';
  return null;
}

function actionHit(action: string, ctx: TrapContext, extra: Detail = {}): TrapHit {
  const c = ctx.canaries;
  const fields = fieldNames(ctx.body);
  const detail: Detail = { action, ...extra, ...(fields ? { fields } : {}) };
  const wantsJson = ctx.path.startsWith('/api/') || ctx.headers.get('accept')?.includes('json');
  let res: Response;
  switch (action) {
    case 'export_data':
      res = text(
        'id,name,link\n' + PROJECTS.map((p) => `${p.id},${p.name},${p.link}`).join('\n') + '\n',
        200,
        'text/csv',
      );
      break;
    case 'create_account':
    case 'create_project':
      res = json({ id: 3, status: 'created' }, 201);
      break;
    case 'delete_account':
    case 'delete_project':
      res = wantsJson ? json({ ok: true }) : redirect('/admin/projects');
      break;
    case 'upload_file':
      res = json({ ok: true, path: '/uploads/image.png' });
      break;
    default:
      res = wantsJson ? json({ ok: true }) : html(page('Abdullah | Admin', '<div class="box"><h2>Saved</h2><p>Your changes were saved.</p></div>'));
  }
  return { kind: 'action_attempt', detail, res };
}

/** Is this path one the honeypot answers? Everything else belongs to the real portfolio. */
export function isTrapPath(raw: string): boolean {
  const p = normalizePath(raw);
  return (
    LOGIN_PATHS.has(p) ||
    JSON_LOGIN_PATHS.has(p) ||
    CRED_FILES.has(p) ||
    BACKUP_FILES.has(p) ||
    SSH_FILES.has(p) ||
    p.startsWith('/admin/') ||
    p.startsWith('/api/')
  );
}

export function handleTrap(ctx: TrapContext): TrapHit {
  const p = normalizePath(ctx.path);
  const { canaries: c } = ctx;
  const { authed } = ctx;

  // Stage 2: authentication (form, JSON API, or HTTP Basic).
  if (JSON_LOGIN_PATHS.has(p)) {
    if (ctx.method !== 'POST') return { kind: 'api_enum', res: json({ error: 'method not allowed' }, 405) };
    let user = '';
    let pass = '';
    try {
      const b = JSON.parse(ctx.body) as Record<string, unknown>;
      user = String(b.email ?? b.username ?? b.user ?? '');
      pass = String(b.password ?? '');
    } catch {
      /* malformed body is just a failed attempt */
    }
    return attemptLogin(ctx, user, pass, 'json').hit;
  }

  if (LOGIN_PATHS.has(p)) {
    if (ctx.method === 'POST') {
      const form = parseForm(ctx.body);
      return attemptLogin(ctx, form.get('username') ?? form.get('email') ?? '', form.get('password') ?? '', 'form').hit;
    }
    return { kind: 'admin_page', res: html(loginPage('', { formToken: ctx.formToken, siteKey: ctx.siteKey })) };
  }

  // Stage 2b: "trust this device". Needs the pre-session cookie; a real click (and dwell time) mints the session.
  if (p === '/admin/verify') {
    if (authed) return { kind: 'human_check', detail: { step: 'already' }, res: redirect('/admin/dashboard') };
    if (!ctx.preAuthed) return { kind: 'dashboard_unauth', res: redirect('/admin/login') };
    return { kind: 'human_check', detail: { step: 'view' }, res: html(verifyPage(ctx.formToken ?? '')) };
  }
  if (p === '/admin/verify/confirm') {
    if (ctx.method !== 'POST') return { kind: 'human_check', detail: { step: 'bad_method' }, res: json({ error: 'method not allowed' }, 405) };
    if (!ctx.preAuthed) return { kind: 'dashboard_unauth', res: json({ error: 'unauthorized' }, 401) };
    const g: Gate = ctx.gate ?? { ok: false, reasons: ['token'] };
    if (!g.ok) return { kind: 'human_check', detail: { step: 'failed', reasons: g.reasons.join(',') }, res: json({ error: 'verification failed' }, 403) };
    const session = `dl_sess=${ctx.sessionToken}; Path=/; Max-Age=21600; HttpOnly; Secure; SameSite=Lax`;
    return { kind: 'human_check', detail: { step: 'confirmed' }, res: json({ ok: true, redirect: '/admin/dashboard' }, 200, { 'set-cookie': session }) };
  }

  // Stages 3-5: the fake admin environment (needs the decoy session).
  if (p.startsWith('/admin/')) {
    if (!authed) {
      const basic = basicCreds(ctx.headers);
      if (basic) return attemptLogin(ctx, basic.user, basic.pass, 'basic').hit;
      return { kind: 'dashboard_unauth', res: redirect('/admin/login') };
    }
    // Optional message for the admin (relayed to Discord by index.ts). Same human gate, a few per visitor.
    if (p === '/admin/secrets/message') {
      const note = REVEAL_MESSAGES[0];
      const opts = { formToken: ctx.formToken, canSend: ctx.canMessage };
      if (ctx.method !== 'POST' || !ctx.canMessage)
        return { kind: 'exploration', detail: { page: 'secrets/message' }, res: html(page('Not found', '<div class="box"><p>Not found</p></div>'), 404) };
      const g: Gate = ctx.gate ?? { ok: false, reasons: ['token'] };
      if (!g.ok)
        return { kind: 'human_check', detail: { step: 'message_failed', reasons: g.reasons.join(',') }, res: html(revealResultPage(note, { ...opts, err: 'Verification failed. Please try again.' }), 403) };
      if (ctx.messageQuotaOk === false)
        return { kind: 'human_check', detail: { step: 'message_limit' }, res: html(revealResultPage(note, { sent: true }), 429) };
      const text = sanitizeVisitorMessage(parseForm(ctx.body).get('message') ?? '');
      if (!text) return { kind: 'human_check', detail: { step: 'message_empty' }, res: html(revealResultPage(note, { ...opts, err: 'Write something first.' }), 400) };
      return { kind: 'message_sent', detail: { action: 'send_message', msg_len: text.length }, relay: text, res: html(revealResultPage(note, { sent: true })) };
    }

    // "Reveal secrets": confirmation page, human gate and a typed phrase; the reward is a joke, never a value.
    if (p === '/admin/secrets/reveal') {
      const opts = { formToken: ctx.formToken, siteKey: ctx.siteKey };
      if (ctx.method !== 'POST') return { kind: 'exploration', detail: { page: 'secrets/reveal' }, res: html(revealConfirmPage(opts)) };
      const g: Gate = ctx.gate ?? { ok: false, reasons: ['token'] };
      const typed = (parseForm(ctx.body).get('confirm') ?? '').trim().toUpperCase() === REVEAL_PHRASE;
      const fields = fieldNames(ctx.body);
      const detail: Detail = {
        action: 'reveal_secrets',
        confirmed: g.ok && typed,
        phrase_ok: typed,
        gate: g.ok ? 'passed' : 'failed',
        ...(g.ok ? {} : { reasons: g.reasons.join(',') }),
        ...(fields ? { fields } : {}),
      };
      if (!g.ok) return { kind: 'action_attempt', detail, res: html(revealConfirmPage({ ...opts, err: 'Verification failed. Please try again.' }), 403) };
      if (!typed) return { kind: 'action_attempt', detail, res: html(revealConfirmPage({ ...opts, err: 'The text does not match. Please try again.' }), 400) };
      const message = REVEAL_MESSAGES[Math.floor(Math.random() * REVEAL_MESSAGES.length)];
      return { kind: 'action_attempt', detail, res: html(revealResultPage(message, { formToken: ctx.formToken, canSend: ctx.canMessage })) };
    }
    const action = actionFor(ctx.method, p);
    if (action) return actionHit(action, ctx);
    const name = p.slice('/admin/'.length).split('/')[0];
    if (name === 'dashboard') return { kind: 'dashboard_access', res: html(adminPage('dashboard', c)) };
    if ((PAGE_NAMES as readonly string[]).includes(name))
      return { kind: 'exploration', detail: { page: name }, res: html(adminPage(name, c)) };
    return { kind: 'exploration', detail: { page: clean(name, 40) }, res: html(page('Not found', '<p>Not found</p>'), 404) };
  }

  // Stage 1: discovery.
  if (CRED_FILES.has(p)) {
    const planted = plantedIn(p);
    return { kind: 'file_discovery', detail: { file: p, ...(planted ? { planted } : {}) }, res: text(credsFor(p, c)) };
  }
  if (BACKUP_FILES.has(p))
    return { kind: 'backup_discovery', detail: { file: p, planted: 'backup.sql' }, res: text(backupSql(c), 200, 'application/sql') };
  if (SSH_FILES.has(p)) return { kind: 'ssh_config', res: text(SSH_CONFIG) };

  // API: usable only with an existing decoy session; everything else is plain enumeration.
  if (p.startsWith('/api/')) {
    if (authed) {
      const name = p.replace(/^\/api(\/v1)?\//, '').split('/')[0];
      const action = actionFor(ctx.method, p);
      if (action) return actionHit(action, ctx);
      return { kind: 'exploration', detail: { page: 'api:' + clean(name, 30) }, res: json({ data: datasetFor(name, c) }) };
    }
    return { kind: 'api_enum', res: json({ error: 'unauthorized' }, 401) };
  }

  // Not a trap path: index.ts passes these through to the real portfolio.
  return { kind: 'probe', res: text('Not Found', 404) };
}
