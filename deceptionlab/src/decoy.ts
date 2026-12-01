import type { Canaries } from './canaries';
import { esc } from './util';

/** Synthetic "Folio CMS" admin: every name, address and number here is invented. */

export const page = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f3f4f6;margin:0;color:#111}main{max-width:820px;margin:32px auto;padding:0 16px}
.card{background:#fff;border:1px solid #d1d5db;border-radius:8px;padding:24px;margin-bottom:16px}input,button,textarea{display:block;width:100%;padding:10px;margin:8px 0;box-sizing:border-box}
button{background:#1d4ed8;color:#fff;border:0;border-radius:6px}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #e5e7eb;padding:6px;text-align:left}
nav a{margin-right:12px}</style></head><body><main>${body}</main></body></html>`;

export const PAGE_NAMES = ['dashboard', 'projects', 'messages', 'users', 'analytics', 'settings', 'backups', 'secrets'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

const NAV = `<nav class="card">${PAGE_NAMES.map((n) => `<a href="/admin/${n}">${n}</a>`).join('')}</nav>`;

type Row = Record<string, string | number>;

export function datasetFor(name: string, c: Canaries): Row[] {
  switch (name) {
    case 'projects':
      return [
        { id: 1, title: 'Atlas Analytics Platform', status: 'published', views: 1840 },
        { id: 2, title: 'Meridian Mobile App', status: 'published', views: 1212 },
        { id: 3, title: 'Quill Docs Editor', status: 'draft', views: 0 },
        { id: 4, title: 'Harbor Infra Toolkit', status: 'published', views: 733 },
      ];
    case 'messages':
      return [
        { id: 31, from: 'alice@example.invalid', subject: 'Collaboration request', received: '2026-11-28' },
        { id: 32, from: 'bob@example.invalid', subject: 'Invoice 2041', received: '2026-11-29' },
        { id: 33, from: 'carol@example.invalid', subject: 'Job opportunity', received: '2026-11-30' },
      ];
    case 'users':
      return [
        { id: 1, email: c.user, role: 'root' },
        { id: 2, email: 'editor@example.invalid', role: 'editor' },
        { id: 3, email: 'guest@example.invalid', role: 'viewer' },
      ];
    case 'analytics':
      return [
        { day: '2026-11-28', visits: 412, unique: 301 },
        { day: '2026-11-29', visits: 388, unique: 274 },
        { day: '2026-11-30', visits: 455, unique: 330 },
      ];
    case 'backups':
      return [
        { file: 'folio-2026-11-30.sql', size: '4.2 MB', created: '2026-11-30' },
        { file: 'folio-2026-11-23.sql', size: '4.1 MB', created: '2026-11-23' },
      ];
    case 'secrets':
      return [
        { name: 'API_KEY', value: c.apiKey.slice(0, 10) + '****' },
        { name: 'JWT_SECRET', value: '********' },
        { name: 'SMTP_PASSWORD', value: '********' },
      ];
    case 'config':
      return [{ env: 'production', features: 'export,sso,uploads' }];
    default:
      return [];
  }
}

const table = (rows: Row[]) =>
  rows.length === 0
    ? '<p>No records.</p>'
    : `<table><tr>${Object.keys(rows[0]).map((k) => `<th>${esc(k)}</th>`).join('')}</tr>${rows
        .map((r) => `<tr>${Object.values(r).map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`)
        .join('')}</table>`;

export function adminPage(name: string, c: Canaries): string {
  let body: string;
  switch (name) {
    case 'dashboard':
      body = `<div class="card"><h2>Dashboard</h2><p>Published projects: 3 &middot; Unread messages: 3 &middot; Visits (7d): 2,914</p></div>`;
      break;
    case 'messages':
      body = `<div class="card"><h2>Messages</h2>${table(datasetFor('messages', c))}<p><a href="/admin/export?type=messages">Export CSV</a></p></div>`;
      break;
    case 'users':
      body = `<div class="card"><h2>Users</h2>${table(datasetFor('users', c))}
<form method="post" action="/admin/users/new"><input name="email" placeholder="New user email"><input name="role" placeholder="Role"><button>Add user</button></form>
<p><a href="/admin/export?type=users">Export CSV</a></p></div>`;
      break;
    case 'settings':
      body = `<div class="card"><h2>Settings</h2><form method="post" action="/admin/settings"><input name="site_title" value="Folio CMS demo">
<input name="smtp_host" value="smtp.folio-cms.invalid"><input name="smtp_password" type="password" placeholder="SMTP password"><button>Save settings</button></form></div>`;
      break;
    case 'backups':
      body = `<div class="card"><h2>Backups</h2>${table(datasetFor('backups', c))}
<p><a href="/admin/backups/download?file=folio-2026-11-30.sql">Download latest</a></p></div>`;
      break;
    case 'secrets':
      body = `<div class="card"><h2>Secrets</h2>${table(datasetFor('secrets', c))}
<form method="post" action="/admin/secrets/reveal"><button>Reveal secrets</button></form></div>`;
      break;
    default:
      body = `<div class="card"><h2>${esc(name)}</h2>${table(datasetFor(name, c))}</div>`;
  }
  return page(`Folio CMS - ${name}`, NAV + body);
}
