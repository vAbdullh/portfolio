# DeceptionLab

Multi-stage web honeypot + attacker-journey correlation engine, running on **Cloudflare Workers + D1**.
Independent of the portfolio site: its own Worker, its own subdomain (`trap.abdullh.tech`), its own database.
All decoy data is synthetic. Canary credentials are derived at runtime from a secret seed and never committed.

## How it works
Every request to the trap host is answered by a decoy, then recorded and correlated off the request path:

| Stage | What the source does | Decoy | Event kind |
|---|---|---|---|
| 1 Discovery | Finds leaked files | `/.env`, `/passwords.env` (root email + password), `/.aws/credentials`, `/.git/config`, `/backup.sql`, `/.ssh/config` | `file_discovery`, `backup_discovery`, `ssh_config` |
| 2 Authentication | Uses the leaked credentials | `POST /admin/login` (form), `POST /api/auth/login` (JSON), HTTP Basic on `/admin/*` | `admin_page`, `login_attempt`, `canary_reuse` |
| 3 Access | Reaches the fake admin | `/admin/dashboard` (needs the decoy session) | `dashboard_unauth`, `dashboard_access` |
| 4 Exploration | Browses the fake Folio CMS | `/admin/{projects,messages,users,analytics,settings,backups,secrets}`, `/api/v1/*` | `exploration`, `api_enum` |
| 5 Interaction | Tries to export, change or create | export, create user, edit settings, upload, reveal secrets, download/restore backup | `action_attempt` |
| 6 Incident | (automatic) | correlation, scoring, one GitHub issue, `contain-recommended` label | |

**Canary ids** say which decoy file leaked a credential: `C1-env` (`/.env*`), `C2-passwords`
(`/passwords.env`), `C3-backup` (`backup.sql`), `C4-api` (API key). Each file gets a different password,
derived from `CANARY_SEED`, so a later login identifies the exact source file.

**Containment is tag-only.** When a canary credential was used *and* the source attempted an operation in the
fake admin, the issue gets the `contain-recommended` label. Nothing is blocked automatically.

Events from the same source (HMAC of IP) within a 6 h window form one **incident** (`HP-<id>`) with a
score and severity. Once an incident has a real trigger and score >= `ISSUE_MIN_SCORE`, it gets **one**
GitHub issue in the private incidents repo; further activity **updates that issue** (max once/min),
preserving analyst notes. A cron (every 5 min) flushes pending updates, marks idle incidents ended and
purges raw events after `RETENTION_DAYS`.

Public, sanitized dashboard: `/lab` (JSON: `/lab/stats.json`). No IPs, payloads or issue links.
Every response carries `X-Robots-Tag: noindex, nofollow, noarchive` (and decoy pages a robots meta tag).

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
  in issues (no pings/links); the dashboard renders via `textContent` under a strict CSP.
- Login passwords are never stored (length only). Stage 5 keeps only the *names* of submitted fields, never values.
  Request bodies are capped at 4 KB.
- Per-incident event storage is capped (500) so floods can't fill D1; counters keep counting.
- A hashed IP is a *source*, not a unique attacker (NAT, proxies, shared scanners).
- Raw IPs live only in D1 (private) and are purged by retention; GitHub issues carry a hash prefix,
  country and ASN only.
