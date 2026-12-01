import type { Kind } from './engine';
import { esc, hmacHex, normalizePath } from './util';

/** Synthetic, deployment-unique decoys. Derived at runtime so no secret-looking strings live in git. */
export interface Canaries {
  user: string;
  password: string;
  apiKey: string;
  dbPassword: string;
  awsKeyId: string;
  awsSecret: string;
}

let cached: { seed: string; value: Canaries } | undefined;
export async function deriveCanaries(seed: string): Promise<Canaries> {
  if (cached?.seed === seed) return cached.value;
  const h = (label: string, n: number) => hmacHex(seed, `canary:${label}`, 32).then((x) => x.slice(0, n));
  const value: Canaries = {
    user: 'svc_admin',
    password: 'Nc-' + (await h('password', 12)),
    apiKey: 'dlk_live_' + (await h('api', 32)),
    dbPassword: await h('db', 20),
    awsKeyId: 'AKIA' + (await h('awsid', 16)).toUpperCase(),
    awsSecret: await h('awssecret', 40),
  };
  cached = { seed, value };
  return value;
}

export interface TrapContext {
  method: string;
  path: string; // raw path
  headers: Headers;
  body: string; // already size-capped
  canaries: Canaries;
  sessionToken: string; // per-actor decoy session cookie value
}

export interface TrapHit {
  kind: Kind;
  detail?: Record<string, string | number | boolean>;
  res: Response;
}

const NOSTORE = { 'cache-control': 'no-store' };
const text = (body: string, status = 200, type = 'text/plain; charset=utf-8', extra: HeadersInit = {}) =>
  new Response(body, { status, headers: { 'content-type': type, ...NOSTORE, ...extra } });
const json = (data: unknown, status = 200) => text(JSON.stringify(data), status, 'application/json');
const html = (body: string, status = 200, extra: HeadersInit = {}) =>
  text(body, status, 'text/html; charset=utf-8', extra);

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

function credsFor(path: string, c: Canaries): string {
  if (path === '/.aws/credentials')
    return `[default]\naws_access_key_id = ${c.awsKeyId}\naws_secret_access_key = ${c.awsSecret}\nregion = eu-west-1\n`;
  if (path === '/.git/config')
    return `[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n[remote "origin"]\n\turl = https://git.novacore.invalid/internal/admin-portal.git\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n`;
  return [
    '# NovaCore admin portal - production',
    'APP_ENV=production',
    'DB_HOST=10.0.4.12',
    'DB_NAME=novacore',
    'DB_USER=novacore_app',
    `DB_PASSWORD=${c.dbPassword}`,
    `ADMIN_USER=${c.user}`,
    `ADMIN_PASSWORD=${c.password}`,
    `API_KEY=${c.apiKey}`,
    '',
  ].join('\n');
}

const BACKUP_SQL = `-- NovaCore backup (synthetic data)
CREATE TABLE users (id INT, email TEXT, role TEXT);
INSERT INTO users VALUES (1,'alice@example.invalid','admin');
INSERT INTO users VALUES (2,'bob@example.invalid','editor');
INSERT INTO users VALUES (3,'carol@example.invalid','viewer');
`;

const SSH_CONFIG = `Host bastion
  HostName bastion.novacore.invalid
  User deploy
  Port 2222
  IdentityFile ~/.ssh/novacore_deploy

Host db-primary
  HostName 10.0.4.12
  User dba
  ProxyJump bastion
`;

const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f4f6;margin:0;color:#111}main{max-width:720px;margin:48px auto;padding:0 16px}
.card{background:#fff;border:1px solid #d1d5db;border-radius:8px;padding:24px}input,button{display:block;width:100%;padding:10px;margin:8px 0;box-sizing:border-box}
button{background:#1d4ed8;color:#fff;border:0;border-radius:6px}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #e5e7eb;padding:6px;text-align:left}</style></head>
<body><main>${body}</main></body></html>`;

const LOGIN_HTML = (err = '') =>
  page(
    'NovaCore Admin',
    `<div class="card"><h2>NovaCore Admin</h2>${err ? `<p style="color:#b91c1c">${esc(err)}</p>` : ''}
<form method="post" action="/admin/login"><input name="username" placeholder="Username" autocomplete="off">
<input name="password" type="password" placeholder="Password"><button>Sign in</button></form></div>`,
  );

const DASHBOARD_HTML = page(
  'NovaCore Admin - Dashboard',
  `<div class="card"><h2>Dashboard</h2><p>Active users: 1,284 &middot; Open tickets: 17</p>
<table><tr><th>User</th><th>Role</th></tr><tr><td>alice@example.invalid</td><td>admin</td></tr>
<tr><td>bob@example.invalid</td><td>editor</td></tr></table>
<p><a href="/backup.sql">Download latest DB backup</a> &middot; <a href="/api/v1/users">API (v1)</a></p></div>`,
);

function parseForm(body: string): URLSearchParams {
  try {
    return new URLSearchParams(body);
  } catch {
    return new URLSearchParams();
  }
}

export function hasSession(headers: Headers, token: string): boolean {
  const cookie = headers.get('cookie') ?? '';
  return cookie.split(';').some((p) => p.trim() === `dl_sess=${token}`);
}

export function handleTrap(ctx: TrapContext): TrapHit {
  const p = normalizePath(ctx.path);
  const { canaries: c } = ctx;

  if (LOGIN_PATHS.has(p)) {
    if (ctx.method === 'POST') {
      const form = parseForm(ctx.body);
      const user = form.get('username') ?? '';
      const pass = form.get('password') ?? '';
      if (user === c.user && pass === c.password) {
        // The attacker used credentials only ever exposed by the decoy file: strongest signal we have.
        return {
          kind: 'canary_reuse',
          detail: { via: 'admin_login', user },
          res: new Response(null, {
            status: 302,
            headers: {
              location: '/admin/dashboard',
              'set-cookie': `dl_sess=${ctx.sessionToken}; Path=/; HttpOnly; Secure; SameSite=Lax`,
              ...NOSTORE,
            },
          }),
        };
      }
      return {
        kind: 'login_attempt',
        // Password is never stored (humans mistype real ones); only its length.
        detail: { user: user.slice(0, 64), pass_len: pass.length },
        res: html(LOGIN_HTML('Invalid username or password.'), 401),
      };
    }
    return { kind: 'admin_page', res: html(LOGIN_HTML()) };
  }

  if (p.startsWith('/admin/')) {
    if (hasSession(ctx.headers, ctx.sessionToken)) return { kind: 'dashboard_access', res: html(DASHBOARD_HTML) };
    return { kind: 'dashboard_unauth', res: new Response(null, { status: 302, headers: { location: '/admin/login', ...NOSTORE } }) };
  }

  if (CRED_FILES.has(p)) return { kind: 'file_discovery', detail: { file: p }, res: text(credsFor(p, c)) };
  if (BACKUP_FILES.has(p)) return { kind: 'backup_discovery', res: text(BACKUP_SQL, 200, 'application/sql') };
  if (SSH_FILES.has(p)) return { kind: 'ssh_config', res: text(SSH_CONFIG) };

  if (p.startsWith('/api/') || p === '/graphql') {
    const auth = ctx.headers.get('authorization') ?? '';
    const key = ctx.headers.get('x-api-key') ?? auth.replace(/^bearer\s+/i, '');
    if (key === c.apiKey) {
      const data = p.endsWith('/users')
        ? [{ id: 1, email: 'alice@example.invalid', role: 'admin' }, { id: 2, email: 'bob@example.invalid', role: 'editor' }]
        : p.endsWith('/config')
          ? { env: 'production', features: ['export', 'sso'] }
          : [];
      return { kind: 'canary_reuse', detail: { via: 'api_key', endpoint: p.slice(0, 80) }, res: json({ data }) };
    }
    return { kind: 'api_enum', res: json({ error: 'missing or invalid api key' }, 401) };
  }

  if (p === '/robots.txt') {
    // Classic lure: well-behaved crawlers ignore it, hostile ones follow the Disallow list.
    return {
      kind: 'probe',
      res: text('User-agent: *\nDisallow: /admin\nDisallow: /backup.sql\nDisallow: /.env\nDisallow: /api/\n'),
    };
  }

  if (p === '/') {
    return {
      kind: 'probe',
      res: html(
        page(
          'DeceptionLab',
          `<div class="card"><h2>DeceptionLab</h2><p>This host is a security research honeypot run by Abdullah. Everything here is synthetic.
Requests are logged. Aggregate, sanitized statistics: <a href="/lab">/lab</a>.</p></div>`,
        ),
      ),
    };
  }

  return { kind: 'probe', res: text('Not Found', 404) };
}
