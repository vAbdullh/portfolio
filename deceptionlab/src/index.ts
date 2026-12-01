import { Hono } from 'hono';
import { DASHBOARD_HTML } from './dashboard';
import { KIND_META } from './engine';
import { flushPending, syncIncident } from './github';
import { publicStats } from './stats';
import { type Gate, checkGate, formToken } from './gate';
import { preCookieValue, sessionCookieValue, verifyPre, verifySession } from './session';
import { purgeOldEvents, recordEvent } from './store';
import { deriveCanaries, handleTrap, isTrapPath } from './traps';
import type { Env } from './types';
import { clean, hmacHex, normalizePath } from './util';

const app = new Hono<{ Bindings: Env }>();
const MAX_BODY = 8192; // a Turnstile token alone can be ~2 KB
const NOINDEX = 'noindex, nofollow, noarchive';

// Public, sanitized dashboard (not recorded as honeypot traffic).
app.get('/lab', (c) =>
  c.html(DASHBOARD_HTML, 200, {
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
    'x-robots-tag': NOINDEX,
  }),
);
app.get('/lab/stats.json', async (c) =>
  c.json(await publicStats(c.env), 200, { 'cache-control': 'public, max-age=60', 'x-robots-tag': NOINDEX }),
);

// Everything else is a decoy: respond, then record + correlate + sync off the request path.
app.all('*', async (c) => {
  const req = c.req.raw;
  const url = new URL(req.url);

  // Not a trap path: this is the real portfolio. Pass it straight through (not recorded, not scored).
  if (!isTrapPath(url.pathname)) {
    if (!c.env.PORTFOLIO) return new Response('Not Found', { status: 404 });
    const res = await c.env.PORTFOLIO.fetch(req);
    if (c.env.NOINDEX_ALL !== '1') return res;
    const out = new Response(res.body, res);
    out.headers.set('x-robots-tag', NOINDEX);
    return out;
  }
  const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
  const now = Date.now();

  const ipActor = await hmacHex(c.env.IP_SALT, ip);
  const canaries = await deriveCanaries(c.env.CANARY_SEED, c.env.DECOY_PASSWORD);

  // Decoy session = signed "<actor>.<sig>" issued after a canary login. It is verified server-side and is NOT tied
  // to the current IP: attackers on mobile/CGNAT/rotating proxies change IP mid-attack, and every later request
  // must still correlate to the same incident (the login source), not split into many.
  const seed = c.env.CANARY_SEED;
  const cookie = req.headers.get('cookie');
  const sessionActor = await verifySession(seed, cookie);
  const preActor = sessionActor ? null : await verifyPre(seed, cookie, now);
  const actor = sessionActor ?? preActor ?? ipActor;
  const sessionToken = await sessionCookieValue(seed, actor);
  const preToken = await preCookieValue(seed, actor, now);
  const pageToken = await formToken(seed, now);

  let body = '';
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) body = (await req.text()).slice(0, MAX_BODY);

  // Human gate: only the login post and the "trust this device" click are judged here.
  let gate: Gate | undefined;
  const np = normalizePath(url.pathname);
  if (req.method === 'POST' && (np === '/admin/login' || np === '/admin/secrets/reveal')) {
    const f = new URLSearchParams(body);
    gate = await checkGate(
      c.env,
      { t: f.get('t'), ck: f.get('ck'), hp: f.get('website'), turnstile: f.get('cf-turnstile-response') },
      now,
      ip,
      { turnstile: true },
    );
  } else if (req.method === 'POST' && np === '/admin/verify/confirm') {
    let j: { v?: string; ck?: string } = {};
    try {
      j = JSON.parse(body);
    } catch {
      /* malformed body fails the gate */
    }
    gate = await checkGate(c.env, { t: j.v, ck: j.ck }, now, ip, { turnstile: false });
  }

  const hit = handleTrap({
    method: req.method,
    path: url.pathname,
    headers: req.headers,
    body,
    canaries,
    sessionToken,
    authed: sessionActor !== null,
    preAuthed: preActor !== null,
    preToken,
    formToken: pageToken,
    siteKey: c.env.TURNSTILE_SITE_KEY,
    gate,
  });

  // Access context: where the request claims to come from (sanitized, capped).
  const referer = req.headers.get('referer');
  const detail = referer ? { ...(hit.detail ?? {}), ref: clean(referer, 120) } : hit.detail;

  const cf = (req as Request & { cf?: { country?: string; asn?: number } }).cf;
  c.executionCtx.waitUntil(
    (async () => {
      try {
        const id = await recordEvent(c.env, {
          now,
          actor,
          ip: clean(ip, 64),
          method: req.method,
          path: clean(url.pathname, 200),
          query: clean(url.search, 200),
          ua: clean(req.headers.get('user-agent'), 200),
          country: cf?.country ?? null,
          asn: cf?.asn ? String(cf.asn) : null,
          kind: hit.kind,
          detail,
        });
        if (KIND_META[hit.kind].stage > 0) await syncIncident(c.env, id, now);
      } catch (err) {
        console.error('record failed', err);
      }
    })(),
  );
  const out = new Response(hit.res.body, hit.res);
  out.headers.set('x-robots-tag', NOINDEX);
  return out;
});

export default {
  fetch: app.fetch,
  async scheduled(_evt: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([flushPending(env), purgeOldEvents(env, Date.now())]));
  },
} satisfies ExportedHandler<Env>;
