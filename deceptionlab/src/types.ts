export interface Env {
  DB: D1Database;
  IP_SALT: string;
  CANARY_SEED: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO: string;
  GITHUB_API?: string; // override for GitHub Enterprise / tests
  ISSUE_MIN_SCORE?: string;
  RETENTION_DAYS?: string;
}
