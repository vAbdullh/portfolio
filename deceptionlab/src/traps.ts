import {
  CANARY_API,
  CANARY_BACKUP,
  CANARY_ENV,
  CANARY_PASSWORDS,
  type Canaries,
  canaryForPassword,
} from './canaries';
import { PAGE_NAMES, PROJECTS, adminPage, datasetFor, loginPage, page } from './decoy';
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
}

export type Detail = Record<string, string | number | boolean>;

export interface TrapHit {
  kind: Kind;
  detail?: Detail;
  res: Response;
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

const LOGIN_PATHS = new Set([
  '/admin',
  '/admin/login',
  '/administrator',
  '/admin.php',
  '/wp-login.php',
  '/wp-admin',
  '/login',
  '/phpmyadmin',
]);
const JSON_LOGIN_PATHS = new Set(['/api/auth/login', '/api/login', '/api/v1/auth/login']);
const CRED_FILES = new Set([
  '/.env',
  '/.env.local',
  '/.env.production',
  '/.env.backup',
  '/passwords.env',
  '/config.env',
  '/credentials.txt',
  '/.aws/credentials',
  '/.git/config',
]);
const BACKUP_FILES = new Set([
  '/backup.sql',
  '/db_backup.sql',
  '/dump.sql',
  '/database.sql',
  '/backups/db_backup.sql',
]);
const SSH_FILES = new Set(['/.ssh/config', '/ssh_config', '/.ssh/authorized_keys']);

/** Which canary was planted in this file (null if none). */
function plantedIn(path: string): string | null {
  if (path === '/passwords.env') return CANARY_PASSWORDS;
  if (path === '/.aws/credentials' || path === '/.git/config') return null;
  return CANARY_ENV;
}

function credsFor(path: string, c: Canaries): string {
  if (path === '/.aws/credentials')
    return `[default]\naws_access_key_id = ${c.awsKeyId}\naws_secret_access_key = ${c.awsSecret}\nregion = eu-central-1\n`;
  if (path === '/.git/config')
    return `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:vAbdullh/portfolio.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n`;
  if (path === '/passwords.env')
    return [
      '# Initial admin credentials - used for the first deploy only.',
      '# Change the password after the first login. DO NOT COMMIT THIS FILE.',
      '',
      `ADMIN_EMAIL=${c.user}`,
      `ADMIN_PASSWORD=${c.passwords[CANARY_PASSWORDS]}`,
      '',
    ].join('\n');
  return [
    'NODE_ENV=production',
    'NEXT_PUBLIC_SITE_URL=https://abdullh.tech',
    `DATABASE_URL=${c.dbUrl}`,
    `JWT_SECRET=${c.jwtSecret}`,
    `ADMIN_EMAIL=${c.user}`,
    `ADMIN_PASSWORD=${c.passwords[CANARY_ENV]}`,
    `RESEND_API_KEY=${c.apiKey}`,
    '',
  ].join('\n');
}

const backupSql = (c: Canaries) => `-- portfolio database dump
CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL, role TEXT DEFAULT 'admin');
INSERT INTO users (email, password, role) VALUES ('${c.user}', '${c.passwords[CANARY_BACKUP]}', 'admin');
CREATE TABLE projects (id SERIAL PRIMARY KEY, name TEXT, link TEXT);
${PROJECTS.map((p) => `INSERT INTO projects (name, link) VALUES ('${p.name}', '${p.link}');`).join('\n')}
`;

const SSH_CONFIG = `Host prod
  HostName ssh.abdullh.tech
  User deploy
  Port 22
  IdentityFile ~/.ssh/id_ed25519

Host db
  HostName pg-primary.internal.abdullh.tech
  User postgres
  ProxyJump prod
`;

const LOGIN_HTML = (err = '') => loginPage(err);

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

function attemptLogin(ctx: TrapContext, user: string, pass: string, method: LoginMethod): { hit: TrapHit; ok: boolean } {
  const c = ctx.canaries;
  const canary = canaryForPassword(c, pass);
  const via = method === 'form' ? 'admin_login' : `${method}_login`;
  // Max-Age so mobile browsers keep it as a persistent cookie rather than a fragile session cookie.
  const cookie = `dl_sess=${ctx.sessionToken}; Path=/; Max-Age=21600; HttpOnly; Secure; SameSite=Lax`;

  if (canary && user.toLowerCase() === c.user) {
    // Credentials only ever exposed by a decoy file: strongest signal we have. Grant the fake session.
    // Form logins get a normal 200 page that sets the cookie and then forwards: some mobile browsers (e.g. Firefox
    // on iOS) drop cookies set on a 302, which looked like "nothing happened". Basic clients still get a redirect.
    const res =
      method === 'json'
        ? json({ ok: true, redirect: '/admin/dashboard' }, 200, { 'set-cookie': cookie })
        : method === 'form'
          ? html(
              page(
                'Signing in',
                '<div class="card"><p>Signing in&hellip; <a href="/admin/dashboard">Continue</a></p></div><meta http-equiv="refresh" content="0;url=/admin/dashboard">',
              ),
              200,
              { 'set-cookie': cookie },
            )
          : redirect('/admin/dashboard', { 'set-cookie': cookie });
    return { ok: true, hit: { kind: 'canary_reuse', detail: { via, method, canary, user: clean(user, 64) }, res } };
  }

  const fail =
    method === 'json'
      ? json({ error: 'invalid credentials' }, 401)
      : method === 'basic'
        ? text('Unauthorized', 401, 'text/plain; charset=utf-8', { 'www-authenticate': 'Basic realm="Admin"' })
        : html(LOGIN_HTML('Invalid email or password.'), 401);

  if (canary) {
    // A planted password with the wrong username is still proof the leaked file was read.
    return { ok: false, hit: { kind: 'canary_reuse', detail: { via, method, canary, user: clean(user, 64), user_mismatch: true }, res: fail } };
  }
  // Password is never stored (humans mistype real ones); only its length.
  return { ok: false, hit: { kind: 'login_attempt', detail: { via, method, user: clean(user, 64), pass_len: pass.length }, res: fail } };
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
    case 'reveal_secrets':
      res = json({ DATABASE_URL: c.dbUrl, JWT_SECRET: c.jwtSecret, RESEND_API_KEY: c.apiKey });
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
    p.startsWith('/api/') ||
    p === '/graphql'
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
    return { kind: 'admin_page', res: html(LOGIN_HTML()) };
  }

  // Stages 3-5: the fake admin environment (needs the decoy session).
  if (p.startsWith('/admin/')) {
    if (!authed) {
      const basic = basicCreds(ctx.headers);
      if (basic) return attemptLogin(ctx, basic.user, basic.pass, 'basic').hit;
      return { kind: 'dashboard_unauth', res: redirect('/admin/login') };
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
    return { kind: 'backup_discovery', detail: { file: p, planted: CANARY_BACKUP }, res: text(backupSql(c), 200, 'application/sql') };
  if (SSH_FILES.has(p)) return { kind: 'ssh_config', res: text(SSH_CONFIG) };

  // API: reused canary key, an existing decoy session, or plain enumeration.
  if (p.startsWith('/api/') || p === '/graphql') {
    const auth = ctx.headers.get('authorization') ?? '';
    const key = ctx.headers.get('x-api-key') ?? auth.replace(/^bearer\s+/i, '');
    const name = p.replace(/^\/api(\/v1)?\//, '').split('/')[0];
    const keyed = key === c.apiKey;
    if (keyed || authed) {
      const action = actionFor(ctx.method, p);
      const via: Detail = keyed ? { via: 'api_key', canary: CANARY_API } : {};
      if (action) return actionHit(action, ctx, via);
      if (keyed)
        return { kind: 'canary_reuse', detail: { ...via, endpoint: clean(p, 80) }, res: json({ data: datasetFor(name, c) }) };
      return { kind: 'exploration', detail: { page: 'api:' + clean(name, 30) }, res: json({ data: datasetFor(name, c) }) };
    }
    return { kind: 'api_enum', res: json({ error: 'missing or invalid api key' }, 401) };
  }

  // Not a trap path: index.ts passes these through to the real portfolio.
  return { kind: 'probe', res: text('Not Found', 404) };
}
