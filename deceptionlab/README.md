# DeceptionLab

Multi-stage web honeypot + attacker-journey correlation engine, running on **Cloudflare Workers + D1**.
Independent of the portfolio site: its own Worker, its own subdomain (`trap.abdullh.tech`), its own database.
All decoy data is synthetic. Canary credentials are derived at runtime from a secret seed and never committed.

## How it works
Every request to the trap host is answered by a decoy, then recorded and correlated off the request path:

| Stage | Decoy | Event kind |
|---|---|---|
| 1 | `/.env`, `/passwords.env`, `/.aws/credentials`, `/.git/config` | `file_discovery` |
| 2 | `/admin`, `/wp-login.php`, ... + `POST /admin/login` | `admin_page`, `login_attempt` |
| 3 | `/admin/*` dashboard (needs decoy session) | `dashboard_unauth`, `dashboard_access` |
| 4 | `/api/*`, `/graphql` | `api_enum` |
| 5 | `/backup.sql`, `/dump.sql` | `backup_discovery` |
| 6 | Canary admin password / API key (planted in stage-1 files) reused | `canary_reuse` |
| 7 | `/.ssh/config` | `ssh_config` |

Events from the same source (HMAC of IP) within a 6 h window form one **incident** (`HP-<id>`) with a
score and severity. Once an incident has a real trigger and score >= `ISSUE_MIN_SCORE`, it gets **one**
GitHub issue in the private incidents repo; further activity **updates that issue** (max once/min),
preserving analyst notes. A cron (every 5 min) flushes pending updates, marks idle incidents ended and
purges raw events after `RETENTION_DAYS`.

Public, sanitized dashboard: `/lab` (JSON: `/lab/stats.json`). No IPs, payloads or issue links.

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
- Login passwords are never stored (length only). Request bodies are capped at 4 KB.
- Per-incident event storage is capped (500) so floods can't fill D1; counters keep counting.
- A hashed IP is a *source*, not a unique attacker (NAT, proxies, shared scanners).
- Raw IPs live only in D1 (private) and are purged by retention; GitHub issues carry a hash prefix,
  country and ASN only.
