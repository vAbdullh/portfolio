# DeceptionLab

Multi-stage web honeypot + attacker-journey correlation engine, running on **Cloudflare Workers + D1**.
It is the **front door of the portfolio**: any request that is not a trap path is passed through (service binding
`PORTFOLIO` -> the real `abdullah-portfolio` Worker), so the host looks exactly like the portfolio. Only trap paths
(`/.env`, `/backup.sql`, `/.ssh/config`, `/admin`, `/api/...`) reach the honeypot. Pass-through traffic is not recorded or scored.
Everything the trap serves is synthetic; canary credentials are derived at runtime from a secret seed and never committed.

## How it works
Trap requests are answered by a decoy, then recorded and correlated off the request path. The decoy admin is themed like
the portfolio and manages the same two public projects (Protothon, RoboCup Website):

| Stage | What the source does | Decoy | Event kind |
|---|---|---|---|
| 1 Discovery | Finds leaked files | `/.env` (admin email + password, DB url, JWT), `/backup.sql`, `/.ssh/config` | `file_discovery`, `backup_discovery`, `ssh_config` |
| 2 Authentication | Uses the leaked credentials | `/admin` -> `POST /admin/login` (form, human gate) -> `/admin/verify` (trust this device); JSON `/api/auth/login` and HTTP Basic are recorded but never granted | `admin_page`, `login_attempt`, `canary_reuse` |
| 3 Access | Reaches the fake admin | `/admin/dashboard` (needs the decoy session) | `dashboard_unauth`, `dashboard_access` |
| 4 Exploration | Browses the fake admin | `/admin/{projects,users,secrets}`, `/api/v1/*` (secrets page lists DB connection, server IP, SSH key, phone: UI only, all masked) | `exploration`, `api_enum` |
| 5 Interaction | Tries to export, edit, create, delete | edit/add/delete project, change account email/password, add user, export, upload, and "Reveal secrets" (see below) | `action_attempt` |
| 6 Incident | (automatic) | correlation, scoring, one GitHub issue, `contain-recommended` label | |

**Canaries.** One admin password is planted in both `.env` and `backup.sql`; reusing it is `canary_reuse` (id `C1-creds`).
Which files the source read is recorded separately (`Decoy files read` in the issue). The
password can be chosen with the `DECOY_PASSWORD` Worker secret (kept out of git; `wrangler secret put DECOY_PASSWORD`);
without it a realistic one is derived from `CANARY_SEED`. Only three decoy files exist on purpose: a real site would not
expose a dozen look-alikes, and `.aws`/`.git`/`passwords.env`/`wp-login.php`/`phpmyadmin` read as bait. There are no aliases.

**Human gate (login).** A correct password alone grants nothing. The login must also pass, in order:
1. **Cloudflare Turnstile** (managed challenge) on the sign-in form, verified server-side (`TURNSTILE_SECRET`, fail-closed).
2. **Click gate + dwell time**: a signed page-render timestamp (at least 1.5 s on the page), an empty hidden honeypot field, and a flag
   the page JS sets only after a *trusted* pointer/touch/key/paste/input event (so pasting by keyboard or mouse works, and Enter works).
3. **"Trust this device" step**: a passed login only sets a 10-minute `dl_pre` cookie that unlocks `/admin/verify`; a real click there
   (again with dwell time) mints the real `dl_sess` session.

JSON and HTTP Basic logins can never pass the gate. A canary credential used without passing it is still recorded
(`canary_reuse`, `gate: failed`, with reasons) so you still see who read `.env`, but nothing is granted. The issue lists the gate
outcomes ("login passed", "login failed (dwell,turnstile)", "device check confirmed"). Honest scope: this stops scripts and raises the
cost for automated browsers and agents; nothing can prove a real browser is driven by a person.

**Reveal secrets is a joke, never a leak.** The button opens an "Are you sure?" page with the Turnstile challenge, the same
click/dwell gate, and a typed confirmation (`REVEAL SECRETS`, case-insensitive). Passing everything shows a funny message
(`REVEAL_MESSAGES` in `src/decoy.ts`; add entries to rotate). No real or canary value is shown. Each attempt is recorded as
`reveal_secrets` with `confirmed`, `phrase_ok` and the gate outcome; the typed text itself is never stored.

**A webhook under the joke (optional).** If the `DISCORD_WEBHOOK_URL` Worker secret is set to a real
`https://discord.com/api/webhooks/...` URL, it is shown openly under the funny message (with a curl one-liner) so the visitor can message
you directly. It is deliberately public: use a webhook on a muted channel in a throwaway server, and expect spam. Anything that does not look
like a Discord webhook URL is never echoed. Nothing is relayed or stored by the Worker, so there is no per-visitor attribution for these messages.

**Closing an issue does not silence a source.** An incident lasts 6 hours after its last activity, so a source that is still active keeps
updating its issue. If that issue was closed and the source has done something *after* the close, the issue is reopened with a comment.
The routine "ended" update (no new activity) never reopens it.

**Containment is tag-only.** When a canary credential was used *and* the source attempted an operation in the
fake admin, the issue gets the `contain-recommended` label. Nothing is blocked automatically.

Events from the same source (HMAC of IP) within a 6 h window form one **incident** (`HP-<id>`) with a
score and severity. Once an incident has a real trigger and score >= `ISSUE_MIN_SCORE`, it gets **one**
GitHub issue in the private incidents repo; further activity **updates that issue** (max once/min),
preserving analyst notes. A cron (every 5 min) flushes pending updates, marks idle incidents ended and
purges raw events after `RETENTION_DAYS`.

There is no public dashboard: nothing about the honeypot is exposed on the site. Findings live only in the private incidents repo.
Every trap response carries `X-Robots-Tag: noindex, nofollow, noarchive` (and decoy pages a robots meta tag).
With `NOINDEX_ALL=1` (set on the trap subdomain) passed-through portfolio pages are noindex too, so the subdomain never
competes with the real site in search results.

## Main domain
`wrangler.jsonc` attaches Worker *routes* on `abdullh.tech` for the trap paths only: `/.env*`, `/backup.sql*`, `/.ssh/config*`,
`/admin*`, `/api/*`. Every other path keeps going to the portfolio Worker (custom domain) and never touches this Worker, so the
portfolio is unaffected and pays no extra requests. Anything a wildcard catches that is not a trap path is passed through to the
portfolio. `trap.abdullh.tech` stays a Custom Domain on this Worker (it mirrors the portfolio, `noindex`); it is optional and can be
removed once the main-domain routes are proven. Caveats: a future portfolio route under `/admin` or `/api` would be shadowed; and if
Bot Fight Mode / managed WAF rules are on for the zone, scope a WAF *skip* rule to these paths only.

## Deploy
1. Create a **private** repo `vAbdullh/deceptionlab-incidents` and a fine-grained token with
   *Issues: Read & write* on that repo only.
2. From this folder:
   ```
   pnpm install --ignore-workspace
   npx wrangler login
   npx wrangler d1 create deceptionlab            # copy database_id into wrangler.jsonc
   npx wrangler d1 migrations apply deceptionlab --remote
   npx wrangler secret put IP_SALT                # long random string
   npx wrangler secret put CANARY_SEED            # another long random string
   npx wrangler secret put DECOY_PASSWORD         # optional: the admin password planted in the decoy files
   npx wrangler secret put TURNSTILE_SECRET       # Turnstile widget secret; set TURNSTILE_SITE_KEY in wrangler.jsonc
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler deploy
   ```
3. In the Cloudflare dashboard, disable Bot Fight Mode / managed WAF rules for `trap.abdullh.tech`
   only, otherwise scanners are blocked before they reach the trap.

## Develop
```
cp /dev/null .dev.vars   # IP_SALT=..., CANARY_SEED=..., GITHUB_TOKEN=..., optional GITHUB_API=http://127.0.0.1:9911
pnpm db:migrate:local && pnpm dev
pnpm test && pnpm typecheck
```

## Security notes
- Attacker-controlled strings are ASCII-sanitized, length-capped and wrapped in Markdown code spans
  in issues (no pings/links).
- Login passwords are never stored (length only). Stage 5 keeps only the *names* of submitted fields, never values.
  Request bodies are capped at 4 KB.
- Per-incident event storage is capped (500) so floods can't fill D1; counters keep counting.
- A hashed IP is a *source*, not a unique attacker (NAT, proxies, shared scanners).
- Raw IPs live only in D1 (private) and are purged by retention; GitHub issues carry a hash prefix,
  country and ASN only.
