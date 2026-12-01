/**
 * The Discord webhook is shown to the visitor on purpose (a muted channel on a throwaway server), so it is only
 * displayed when it really looks like a Discord webhook URL; anything else is ignored rather than echoed to the page.
 */
const WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

export const visibleWebhook = (value?: string): string | undefined => (value && WEBHOOK.test(value) ? value : undefined);
