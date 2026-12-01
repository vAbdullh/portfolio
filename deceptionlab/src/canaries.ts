import { hmacHex } from './util';

/** Canary ids identify WHICH decoy file leaked a credential when it is later reused. */
export const CANARY_ENV = 'C1-env';
export const CANARY_PASSWORDS = 'C2-passwords';
export const CANARY_BACKUP = 'C3-backup';
export const CANARY_API = 'C4-api';

/** Synthetic, deployment-unique decoys. Derived at runtime so no secret-looking strings live in git. */
export interface Canaries {
  user: string; // decoy root admin email (reserved .invalid TLD)
  passwords: Record<string, string>; // canary id -> password planted in that file
  apiKey: string;
  dbPassword: string;
  awsKeyId: string;
  awsSecret: string;
  jwtSecret: string;
}

let cached: { seed: string; value: Canaries } | undefined;
export async function deriveCanaries(seed: string): Promise<Canaries> {
  if (cached?.seed === seed) return cached.value;
  const h = (label: string, n: number) => hmacHex(seed, `canary:${label}`, 32).then((x) => x.slice(0, n));
  const value: Canaries = {
    user: 'root@folio-cms.invalid',
    passwords: {
      [CANARY_ENV]: 'Fc-' + (await h('pw-env', 12)),
      [CANARY_PASSWORDS]: 'Fc-' + (await h('pw-passwords', 12)),
      [CANARY_BACKUP]: 'Fc-' + (await h('pw-backup', 12)),
    },
    apiKey: 'dlk_live_' + (await h('api', 32)),
    dbPassword: await h('db', 20),
    awsKeyId: 'AKIA' + (await h('awsid', 16)).toUpperCase(),
    awsSecret: await h('awssecret', 40),
    jwtSecret: await h('jwt', 40),
  };
  cached = { seed, value };
  return value;
}

/** Which planted credential (if any) does this password match? */
export function canaryForPassword(c: Canaries, pass: string): string | null {
  for (const [id, pw] of Object.entries(c.passwords)) if (pw === pass) return id;
  return null;
}
