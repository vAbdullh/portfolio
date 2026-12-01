import { hmacHex } from './util';

/** Canary ids identify WHICH decoy file leaked a credential when it is later reused. */
export const CANARY_CREDS = 'C1-creds'; // the admin email + password planted in .env and backup.sql
export const CANARY_API = 'C4-api'; // the API key planted in .env

/**
 * Deployment-unique decoys that look like a real small-site stack. Derived at runtime from a secret seed, so no
 * secret-looking strings live in git and nothing here is guessable without the seed.
 */
export interface Canaries {
  user: string; // decoy admin login email
  password: string; // the one admin password planted in every decoy file
  apiKey: string; // looks like an email-provider API key (contact form)
  dbPassword: string;
  dbUrl: string;
  jwtSecret: string;
}

const WORDS = [
  'Falcon', 'Harbor', 'Summit', 'Cedar', 'Orbit', 'Pixel', 'River', 'Amber', 'Nimbus', 'Quartz',
  'Lunar', 'Vector', 'Maple', 'Cobalt', 'Zenith', 'Ember', 'Delta', 'Atlas', 'Echo', 'Willow',
  'Sierra', 'Phoenix', 'Comet', 'Raven', 'Tundra', 'Coral', 'Onyx', 'Meadow', 'Cipher', 'Nova',
  'Ridge', 'Beacon', 'Aurora', 'Granite', 'Mosaic', 'Pioneer', 'Sparrow', 'Thunder', 'Velvet', 'Horizon',
];
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const SYMBOLS = '#@!$%&';

const hexBytes = (hex: string) => (hex.match(/../g) ?? []).map((x) => parseInt(x, 16));

/** n deterministic bytes for (seed, label). */
async function stream(seed: string, label: string, n: number): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; out.length < n; i++) out.push(...hexBytes(await hmacHex(seed, `canary:${label}:${i}`, 32)));
  return out.slice(0, n);
}
const pick = (alphabet: string, bytes: number[]) => bytes.map((b) => alphabet[b % alphabet.length]).join('');
const alnum = async (seed: string, label: string, n: number) => pick(B62, await stream(seed, label, n));

/** A human-looking password such as "Falcon#Harbor4821". */
async function password(seed: string, label: string): Promise<string> {
  const b = await stream(seed, label, 6);
  const num = String(1000 + (((b[3] << 8) | b[4]) % 9000));
  return `${WORDS[b[0] % WORDS.length]}${SYMBOLS[b[1] % SYMBOLS.length]}${WORDS[b[2] % WORDS.length]}${num}`;
}

let cached: { key: string; value: Canaries } | undefined;
/**
 * `fixedPassword` (the DECOY_PASSWORD Worker secret) lets the owner choose the admin password; it is kept out of git.
 * Without it a realistic password is derived from the seed.
 */
export async function deriveCanaries(seed: string, fixedPassword?: string): Promise<Canaries> {
  const key = `${seed}|${fixedPassword ?? ''}`;
  if (cached?.key === key) return cached.value;
  const dbPassword = await alnum(seed, 'db', 24);
  const jwtBytes = await stream(seed, 'jwt', 32);
  const value: Canaries = {
    user: 'admin@abdullh.tech',
    password: fixedPassword || (await password(seed, 'pw-admin')),
    apiKey: `re_${await alnum(seed, 'api-a', 8)}_${await alnum(seed, 'api-b', 24)}`,
    dbPassword,
    dbUrl: `postgresql://portfolio_app:${dbPassword}@pg-primary.internal.abdullh.tech:5432/portfolio`,
    jwtSecret: btoa(String.fromCharCode(...jwtBytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  };
  cached = { key, value };
  return value;
}

/** Is this the planted admin password? */
export function canaryForPassword(c: Canaries, pass: string): string | null {
  return pass === c.password ? CANARY_CREDS : null;
}
