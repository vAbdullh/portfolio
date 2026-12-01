export interface Env {
  DB: D1Database;
  PORTFOLIO?: Fetcher; // service binding to the real portfolio Worker; non-trap requests pass through to it
  NOINDEX_ALL?: string; // "1": also mark passed-through portfolio pages noindex (use on the trap subdomain)
  IP_SALT: string;
  CANARY_SEED: string;
  TURNSTILE_SECRET?: string; // secret: Cloudflare Turnstile secret key; without it the Turnstile check is skipped
  TURNSTILE_SITE_KEY?: string; // public widget key rendered on the login page
  DISCORD_WEBHOOK_URL?: string; // secret: where visitor messages are relayed; the message form is hidden until it is set
  DECOY_PASSWORD?: string; // optional secret: the admin password planted in the decoy files (kept out of git)
  GITHUB_TOKEN?: string;
  GITHUB_REPO: string;
  GITHUB_API?: string; // override for GitHub Enterprise / tests
  ISSUE_MIN_SCORE?: string;
  RETENTION_DAYS?: string;
}
