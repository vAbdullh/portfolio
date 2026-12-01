const encoder = new TextEncoder();

export async function hmacHex(secret: string, message: string, bytes = 16): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(sig).slice(0, bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Attacker-controlled text -> printable ASCII, bounded. Never trust the input. */
export function clean(input: unknown, max = 200): string {
  const s = String(input ?? '').replace(/[^\x20-\x7e]/g, '?');
  return s.length > max ? s.slice(0, max - 3) + '...' : s;
}

export function esc(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Safe inline-code Markdown for GitHub (no pings, no links, no table breaks). */
export function mdCode(input: unknown, max = 120): string {
  const c = clean(input, max).replace(/`/g, "'").replace(/\|/g, '/');
  return c === '' ? '`-`' : '`' + c + '`';
}

export function normalizePath(raw: string): string {
  let p = raw;
  try {
    p = decodeURIComponent(raw);
  } catch {
    /* keep raw */
  }
  p = p.toLowerCase().replace(/\/{2,}/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p;
}
