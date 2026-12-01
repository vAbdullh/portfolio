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
