import type { Canaries } from './canaries';
import { esc } from './util';

/**
 * The decoy admin is dressed like the portfolio itself (black, mint-white text, #483D8B accent, bordered cards,
 * the <Abdullah/> pixel header) and manages the same two public projects, so it reads as the site's real back office.
 */

export const PROJECTS = [
  { id: 1, name: 'Protothon', link: 'https://protothon.info/' },
  { id: 2, name: 'RoboCup Website', link: 'https://robocup.abdullh.tech/' },
];

const CSS = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:#000;color:#f5fffa;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}
.top{display:flex;flex-direction:column;align-items:center;padding:20px 16px 8px}.brand{font-size:24px;color:#483D8B;text-decoration:none}
.brand b{font-family:'Pixelify Sans',monospace;font-size:30px;color:#fff;font-weight:700;padding:0 4px}.sub{font-family:'Russo One',sans-serif;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:rgba(245,255,250,.5);margin-top:2px}
main{width:100%;max-width:880px;margin:0 auto;padding:8px 16px 32px;flex:1}
nav{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin:8px 0 16px}nav a{font-size:12px;text-transform:uppercase;letter-spacing:.08em;font-weight:700;color:rgba(245,255,250,.7);text-decoration:none;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.05);padding:6px 14px;border-radius:999px}
nav a:hover{color:#fff;border-color:#483D8B}
.box{border:2px solid #16161b;background:rgba(19,20,22,.49);border-radius:10px;padding:16px;margin-bottom:14px}
h2{margin:0 0 12px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:rgba(245,255,250,.6);font-weight:700}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.stat b{display:block;font-family:'Russo One',sans-serif;font-size:28px;color:#fff}.stat span{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:rgba(245,255,250,.5)}
label{display:block;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:rgba(245,255,250,.5);margin:10px 0 4px}
input{width:100%;background:#16161b;color:#f5fffa;border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:10px 12px;font-size:14px}input:focus{outline:2px solid #483D8B}
button{background:#483D8B;color:#fff;border:0;border-radius:10px;padding:10px 16px;font-size:14px;cursor:pointer;margin-top:12px}a.btn{display:inline-block;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:#fff;text-decoration:none;border-radius:10px;padding:10px 16px;font-size:14px}button:disabled{opacity:.5;cursor:not-allowed}button.ghost{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1)}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.row form{margin:0}a{color:#f5fffa}code{font-family:ui-monospace,monospace;color:#c9c3ea;word-break:break-all}
table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #16161b;padding:8px 6px;text-align:left;font-size:13px;word-break:break-all}th{color:rgba(245,255,250,.5);font-weight:600}
.hw{list-style:none;margin:0;padding:0;text-align:left}.hw li{margin:7px 0}.hw a{font-size:13px;color:#483D8B;text-decoration:none}.hw a:hover{text-decoration:underline;color:#6a5cc4}.hw svg{vertical-align:-1px;margin-left:5px}
.err{color:#f87171;font-size:13px;margin:0 0 8px}foot,.foot{display:flex;gap:16px;justify-content:center;padding:14px;font-size:12px;color:rgba(245,255,250,.4)}.foot a{color:rgba(245,255,250,.6);text-decoration:none}`;

export const page = (title: string, body: string, nav = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>${esc(title)}</title>
<link rel="icon" href="/favicon.png"><link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Pixelify+Sans:wght@700&family=Russo+One&display=swap">
<style>${CSS}</style></head><body><header class="top"><a class="brand" href="/">&lt;<b>Abdullah</b>/&gt;</a><div class="sub">Admin</div></header>
<main>${nav}${body}</main>
<div class="foot"><a href="https://github.com/vAbdullh" rel="noopener noreferrer">GitHub</a><a href="https://www.linkedin.com/in/abdullah-alhalawani/" rel="noopener noreferrer">LinkedIn</a></div></body></html>`;

export const PAGE_NAMES = ['dashboard', 'projects', 'users', 'secrets'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

const NAV = `<nav>${PAGE_NAMES.map((n) => `<a href="/admin/${n}">${n}</a>`).join('')}<a href="/">View site</a></nav>`;

type Row = Record<string, string | number>;


export function datasetFor(name: string, c: Canaries): Row[] {
  switch (name) {
    case 'projects':
      return PROJECTS.map((p) => ({ ...p }));
    case 'users':
      return [{ id: 1, email: c.user, role: 'admin' }];
    case 'secrets':
      // UI only: just the first characters, like a masked field. Nothing here is a real value.
      return [
        { name: 'DATABASE_URL', value: 'post*******' },
        { name: 'SERVER_IP', value: '104.*******' },
        { name: 'SSH_PRIVATE_KEY', value: '----*******' },
        { name: 'PHONE', value: '+966*******' },
      ];
    case 'config':
      return [{ env: 'production', framework: 'next', node: '22' }];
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

export interface PageOpts {
  formToken?: string; // signed page-render timestamp (dwell-time check)
  siteKey?: string; // Cloudflare Turnstile site key (public)
}

/** Sets the "ck" field only after a REAL (trusted) pointer, touch, key, paste or input event: paste by mouse or keyboard is fine. */
const GATE_JS = `(function(){var f=document.getElementById('lf');if(!f)return;var ck=f.querySelector('[name=ck]'),t0=Date.now(),ok=false;
function m(e){if(e.isTrusted)ok=true}
['pointerdown','mousedown','touchstart','keydown','paste','input'].forEach(function(n){f.addEventListener(n,m,true)});
f.addEventListener('submit',function(){ck.value=(ok?'1':'0')+'.'+(Date.now()-t0)});})();`;

export const loginPage = (err = '', o: PageOpts = {}) =>
  page(
    'Abdullah | Admin',
    `<div class="box" style="max-width:380px;margin:24px auto"><h2>Sign in</h2>${err ? `<p class="err">${esc(err)}</p>` : ''}
<form id="lf" method="post" action="/admin/login"><label>Email</label><input name="username" type="email" autocomplete="username" required>
<label>Password</label><input name="password" type="password" autocomplete="current-password" required>
<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;height:0;width:0;opacity:0">
<input type="hidden" name="t" value="${esc(o.formToken ?? '')}"><input type="hidden" name="ck" value="">
${o.siteKey ? `<div class="cf-turnstile" data-sitekey="${esc(o.siteKey)}" data-theme="dark" style="margin-top:12px"></div>` : ''}
<button style="width:100%">Sign in</button></form></div>
${o.siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}<script>${GATE_JS}</script>`,
  );

/** Step 2 of the login: a person has to click "Trust this device" before any session exists. */
export const verifyPage = (formToken: string) =>
  page(
    'Abdullah | Admin',
    `<div class="box" style="max-width:420px;margin:24px auto"><h2>Verify this device</h2><p>For your security, confirm this is you before continuing.</p>
<p id="vmsg" class="err" style="display:none"></p><button id="trust" style="width:100%" disabled>Trust this device</button></div>
<script>(function(){var b=document.getElementById('trust'),m=document.getElementById('vmsg'),t0=Date.now(),ok=false;
setTimeout(function(){b.disabled=false},1700);
['pointerdown','mousedown','touchstart','keydown'].forEach(function(n){b.addEventListener(n,function(e){if(e.isTrusted)ok=true},true)});
b.addEventListener('click',function(){b.disabled=true;
fetch('/admin/verify/confirm',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({v:'${esc(formToken)}',ck:(ok?'1':'0')+'.'+(Date.now()-t0)})})
.then(function(r){return r.json().then(function(j){return[r.ok,j]})})
.then(function(x){if(x[0]&&x[1].redirect){location.href=x[1].redirect}else{m.textContent='Verification failed. Please try again.';m.style.display='block';b.disabled=false}})
.catch(function(){m.textContent='Something went wrong. Please try again.';m.style.display='block';b.disabled=false})});})();</script>`,
  );

/** The phrase a visitor must type before "revealing" anything (compared case-insensitively). */
export const REVEAL_PHRASE = 'REVEAL SECRETS';

/** Small line under the webhook URL. */
export const WEBHOOK_NOTE = "I already know you're going to spam it anyway. The channel is muted.";

/** What they get instead of secrets. Add more entries to rotate. */
export const REVEAL_MESSAGES = ['Thanks for the visit. Next time, kiss the firewall goodbye.'];

export const revealConfirmPage = (o: PageOpts & { err?: string } = {}) =>
  page(
    'Abdullah | Admin - reveal secrets',
    `<div class="box" style="max-width:460px;margin:24px auto"><h2>Reveal secrets</h2>
<p><b>Are you sure you want to reveal the secrets?</b></p>
<p style="color:rgba(245,255,250,.6);font-size:13px">This will display the database connection, server IP, SSH key and phone number. This action is recorded.</p>
${o.err ? `<p class="err">${esc(o.err)}</p>` : ''}
<form id="lf" method="post" action="/admin/secrets/reveal"><label>Type <b>${esc(REVEAL_PHRASE)}</b> to confirm</label>
<input name="confirm" autocomplete="off" autocapitalize="characters" spellcheck="false">
<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;height:0;width:0;opacity:0">
<input type="hidden" name="t" value="${esc(o.formToken ?? '')}"><input type="hidden" name="ck" value="">
${o.siteKey ? `<div class="cf-turnstile" data-sitekey="${esc(o.siteKey)}" data-theme="dark" style="margin-top:12px"></div>` : ''}
<div class="row"><button id="go" disabled>Confirm</button><a class="btn" href="/admin/secrets" style="margin-top:12px">Cancel</a></div></form></div>
${o.siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}<script>${GATE_JS}
(function(){var i=document.querySelector('[name=confirm]'),g=document.getElementById('go');function u(){g.disabled=i.value.trim().toUpperCase()!=='${esc(REVEAL_PHRASE)}'}['input','paste','keyup','change'].forEach(function(n){i.addEventListener(n,u)});u();})();</script>`,
    NAV,
  );

/** Real, verified links, with a sarcastic caption each. Opened in a new tab without a referrer. */
export const HOMEWORK: { label: string; url: string }[] = [
  { label: 'How to spot a honeypot (hint: you are standing in one)', url: 'https://en.wikipedia.org/wiki/Honeypot_(computing)' },
  { label: 'Learn web security properly, for free', url: 'https://portswigger.net/web-security' },
  { label: 'Hacker101: free lessons, so your next attempt is less embarrassing', url: 'https://www.hacker101.com/' },
  { label: 'TryHackMe: legal targets that actually want to be hacked', url: 'https://tryhackme.com/' },
];

/** "External link" icon (Feather, MIT). Inherits the link colour. */
const EXT_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';

export const revealResultPage = (message: string, o: { webhookUrl?: string } = {}) =>
  page(
    'Abdullah | Admin - secrets',
    `<div class="box" style="max-width:520px;margin:24px auto;text-align:center"><h2>Secrets</h2>
<p style="font-size:20px;line-height:1.5;margin:20px 0">${esc(message)}</p>
${
  o.webhookUrl
    ? `<p style="margin:18px 0 8px;color:rgba(245,255,250,.7)">Got something to say? Tell the admin:</p>
<code style="display:block;user-select:all;word-break:break-all;text-align:left;background:#16161b;border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:10px 12px;font-size:12px">${esc(o.webhookUrl)}</code>
<p style="font-size:12px;color:rgba(245,255,250,.6);text-align:left;margin:8px 0 6px">${esc(WEBHOOK_NOTE)}</p>
<p style="font-size:11px;color:rgba(245,255,250,.4);text-align:left;word-break:break-all">curl -H "Content-Type: application/json" -d '{"content":"hello"}' ${esc(o.webhookUrl)}</p>`
    : ''
}
<h2 style="margin-top:22px">Homework 📚</h2>
<ul class="hw">${HOMEWORK.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.label)}${EXT_ICON}</a></li>`).join('')}</ul></div>`,
    NAV,
  );

export function adminPage(name: string, c: Canaries): string {
  let body: string;
  switch (name) {
    case 'projects':
      body =
        PROJECTS.map(
          (p) => `<div class="box"><h2>${esc(p.name)}</h2>
<form method="post" action="/admin/projects/${p.id}"><label>Name</label><input name="name" value="${esc(p.name)}">
<label>Link</label><input name="link" value="${esc(p.link)}"><div class="row"><button>Save</button></div></form>
<form method="post" action="/admin/projects/${p.id}/delete"><button class="ghost">Delete</button></form></div>`,
        ).join('') +
        `<div class="box"><h2>Add project</h2><form method="post" action="/admin/projects/new"><label>Name</label><input name="name">
<label>Link</label><input name="link"><button>Add project</button></form><p><a href="/admin/export?type=projects">Export</a></p></div>`;
      break;
    case 'users':
      body = `<div class="box"><h2>Account</h2><form method="post" action="/admin/users/1"><label>Email</label><input name="email" type="email" value="${esc(c.user)}">
<label>Password</label><input name="password" type="password" value="••••••••••" autocomplete="new-password"><button>Update credentials</button></form></div>
<div class="box"><h2>Add user</h2><form method="post" action="/admin/users/new"><label>Email</label><input name="email" type="email"><label>Password</label><input name="password" type="password" autocomplete="new-password"><button>Add user</button></form></div>`;
      break;
    case 'secrets':
      body = `<div class="box"><h2>Environment</h2>${table(datasetFor('secrets', c))}
<p><a class="btn" href="/admin/secrets/reveal">Reveal secrets</a></p></div>`;
      break;
    default:
      body = `<div class="grid"><div class="box stat"><b>${PROJECTS.length}</b><span>Projects</span></div><div class="box stat"><b>1</b><span>Users</span></div><div class="box stat"><b>prod</b><span>Environment</span></div></div>
<div class="box"><h2>Quick links</h2><div class="row"><a href="/admin/projects">Projects</a> &middot; <a href="/admin/users">Account</a> &middot; <a href="/admin/secrets">Environment</a></div></div>`;
  }
  return page(`Abdullah | Admin - ${name}`, body, NAV);
}
