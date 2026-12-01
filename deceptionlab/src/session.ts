import { hmacHex } from './util';

/**
 * Decoy session cookie: "<actor>.<sig>", sig = HMAC(CANARY_SEED, "session:<actor>").
 * Issued after a canary login; verifying it needs no database and no IP match.
 */
export const signSession = (seed: string, actor: string) => hmacHex(seed, `session:${actor}`, 16);

export const sessionCookieValue = async (seed: string, actor: string) => `${actor}.${await signSession(seed, actor)}`;

/** Returns the login-source actor if the Cookie header carries a valid decoy session, else null. */
export async function verifySession(seed: string, cookieHeader: string | null): Promise<string | null> {
  const m = /(?:^|;\s*)dl_sess=([0-9a-f]{32})\.([0-9a-f]{32})(?:;|$)/.exec(cookieHeader ?? '');
  return m && (await signSession(seed, m[1])) === m[2] ? m[1] : null;
}

/**
 * Pre-session cookie, issued after a correct password + passed human gate but BEFORE the "trust this device" click:
 * "<actor>.<issued-ms>.<sig>". It only unlocks /admin/verify, never the admin itself.
 */
export async function preCookieValue(seed: string, actor: string, now: number): Promise<string> {
  const ts = String(now);
  return `${actor}.${ts}.${await hmacHex(seed, `pre:${actor}.${ts}`, 16)}`;
}

export async function verifyPre(seed: string, cookieHeader: string | null, now: number, maxAgeMs = 600_000): Promise<string | null> {
  const m = /(?:^|;\s*)dl_pre=([0-9a-f]{32})\.(\d{10,14})\.([0-9a-f]{32})(?:;|$)/.exec(cookieHeader ?? '');
  if (!m) return null;
  const age = now - Number(m[2]);
  if (age < 0 || age > maxAgeMs) return null;
  return (await hmacHex(seed, `pre:${m[1]}.${m[2]}`, 16)) === m[3] ? m[1] : null;
}
