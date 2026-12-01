import { clean } from './util';
import type { Env } from './types';

/**
 * Optional "leave a message for the admin": the visitor's text is relayed to a Discord webhook (a Worker secret that is
 * never exposed to the page). Text is neutralised first, goes in a code block, can't ping anyone or unfurl links.
 * The text is NOT stored anywhere else: only its length is recorded.
 */
export const MAX_MESSAGE = 300;
export const MAX_PER_VISITOR = 3;
export const MAX_PER_HOUR = 20;

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export function sanitizeVisitorMessage(raw: string): string {
  const t = raw
    .replace(BIDI, '')
    .replace(CTRL, '')
    .replace(/\r\n?/g, '\n')
    .replace(/https?:\/\//gi, (m) => m.toLowerCase().replace('http', 'hxxp')) // defang links
    .replace(/```/g, "'''")
    .replace(/`/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return [...t].slice(0, MAX_MESSAGE).join('');
}

const WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

export const webhookConfigured = (env: Pick<Env, 'DISCORD_WEBHOOK_URL'>) => WEBHOOK.test(env.DISCORD_WEBHOOK_URL ?? '');

/** Enough to correlate with the GitHub issue; deliberately no IP. */
export async function sendToDiscord(env: Pick<Env, 'DISCORD_WEBHOOK_URL' | 'DB'>, incidentId: number, text: string): Promise<boolean> {
  if (!webhookConfigured(env)) return false;
  const inc = await env.DB.prepare('SELECT severity, country FROM incidents WHERE id = ?1')
    .bind(incidentId)
    .first<{ severity: string; country: string | null }>();
  const head = `📨 Visitor message · HP-${incidentId} · ${inc?.severity ?? '?'} · ${clean(inc?.country ?? '?', 4)}`;
  try {
    const res = await fetch(env.DISCORD_WEBHOOK_URL as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'DeceptionLab',
        content: `${head}\n\`\`\`\n${text}\n\`\`\``,
        allowed_mentions: { parse: [] }, // no @everyone/@here/user/role pings
        flags: 4, // suppress link embeds
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** At most MAX_PER_VISITOR per source (6 h window) and MAX_PER_HOUR overall. */
export async function messageQuotaOk(env: Pick<Env, 'DB'>, actor: string, now: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM events WHERE actor = ?1 AND kind = 'message_sent' AND ts > ?2) AS mine,
            (SELECT COUNT(*) FROM events WHERE kind = 'message_sent' AND ts > ?3) AS hour`,
  )
    .bind(actor, now - 6 * 3_600_000, now - 3_600_000)
    .first<{ mine: number; hour: number }>();
  return (row?.mine ?? 0) < MAX_PER_VISITOR && (row?.hour ?? 0) < MAX_PER_HOUR;
}
