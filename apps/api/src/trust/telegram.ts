// Confirming a phone number through Telegram. The member opens a one-time link to Olora's bot and taps "Share my number".
// Telegram, not the member, supplies the number, and Olora accepts it only if it is the sender's own contact and equals the number
// the member saved. Free to run: the Telegram Bot API has no per-message charge.
export interface TelegramApi { readonly configured: boolean; readonly botUsername: string; readonly secret: string; call(method: string, body: Record<string, unknown>): Promise<void> }

export const noTelegram: TelegramApi = { configured: false, botUsername: '', secret: '', call: async () => { throw new Error('telegram_not_configured'); } };

export function telegramApi(o: { token: string; botUsername: string; secret: string; fetchImpl?: typeof fetch; timeoutMs?: number }): TelegramApi {
  const f = o.fetchImpl ?? fetch;
  return {
    configured: true, botUsername: o.botUsername, secret: o.secret,
    async call(method, body) {
      const res = await f(`https://api.telegram.org/bot${o.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(o.timeoutMs ?? 8000) });
      if (!res.ok) {
        // Only Telegram's numeric error code and any retry delay are kept. Never the URL (it holds the bot token) or the response text.
        let code = res.status, wait = 0;
        try { const j = await res.json() as { error_code?: number; parameters?: { retry_after?: number } }; if (typeof j.error_code === 'number') code = j.error_code; if (typeof j.parameters?.retry_after === 'number') wait = j.parameters.retry_after; } catch { /* not JSON */ }
        throw new Error(`telegram_http_${code}${wait ? `_retry_${wait}` : ''}`);
      }
    },
  };
}

/** What Olora reads from an update Telegram posts to the webhook. Everything else is ignored. */
export interface TgUpdate { message?: { chat?: { id?: number; type?: string }; from?: { id?: number }; text?: string; contact?: { phone_number?: string; user_id?: number } } }
