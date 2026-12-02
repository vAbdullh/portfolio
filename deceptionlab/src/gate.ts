import type { Env } from './types';
import { hmacHex } from './util';

/**
 * "Human gate": what a login attempt must show before the decoy grants anything.
 * Honest scope: the dwell/click/honeypot checks stop scripts that do not run the page; Turnstile is what raises the
 * cost for automated browsers and agents. None of it can guarantee that a real browser is driven by a person.
 */
export interface Gate {
  ok: boolean;
  reasons: string[]; // why it failed: token, dwell, honeypot, click, turnstile, turnstile_error
}

export const MIN_DWELL_MS = 1500; // a person needs a moment to paste/type and click
export const MAX_TOKEN_AGE_MS = 30 * 60_000;

/** Stateless signed timestamp embedded in a page when it is rendered: "<ms>.<sig>". */
export async function formToken(seed: string, now: number): Promise<string> {
  return `${now}.${await hmacHex(seed, `form:${now}`, 16)}`;
}

/** Milliseconds since the token was issued, or null if it is missing/forged. */
async function tokenAge(seed: string, token: string | null | undefined, now: number): Promise<number | null> {
  const m = /^(\d{10,14})\.([0-9a-f]{32})$/.exec(token ?? '');
  if (!m || (await hmacHex(seed, `form:${m[1]}`, 16)) !== m[2]) return null;
  return now - Number(m[1]);
}

export interface GateInput {
  t?: string | null; // signed page-render token
  ck?: string | null; // set by page JS after a trusted (real) click, tap or key press: "1.<ms>"
  hp?: string | null; // hidden honeypot field, must stay empty
  turnstile?: string | null; // cf-turnstile-response
}

async function verifyTurnstile(secret: string, response: string, ip: string): Promise<'ok' | 'fail' | 'error'> {
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response, remoteip: ip }),
    });
    if (!res.ok) return 'error';
    return ((await res.json()) as { success?: boolean }).success === true ? 'ok' : 'fail';
  } catch {
    return 'error';
  }
}

export async function checkGate(
  env: Pick<Env, 'CANARY_SEED' | 'TURNSTILE_SECRET'>,
  input: GateInput,
  now: number,
  ip: string,
  opts: { turnstile: boolean },
): Promise<Gate> {
  const reasons: string[] = [];
  const age = await tokenAge(env.CANARY_SEED, input.t, now);
  if (age === null) reasons.push('token');
  else if (age < MIN_DWELL_MS || age > MAX_TOKEN_AGE_MS) reasons.push('dwell');
  if (input.hp) reasons.push('honeypot');
  if (!/^1\.\d{1,9}$/.test(input.ck ?? '')) reasons.push('click');
  if (opts.turnstile && env.TURNSTILE_SECRET) {
    const r = input.turnstile ? await verifyTurnstile(env.TURNSTILE_SECRET, input.turnstile, ip) : 'fail';
    if (r === 'fail') reasons.push('turnstile');
    if (r === 'error') reasons.push('turnstile_error'); // fail closed
  }
  return { ok: reasons.length === 0, reasons };
}
