// Confirming a phone number through Telegram. The member opens a one-time link to Olora's bot and taps "Share my number".
// Telegram, not the member, supplies the number, and Olora accepts it only if it is the sender's own contact and equals the number
// the member saved. Free to run: the Telegram Bot API has no per-message charge.
// Olora never calls Telegram: it answers inside Telegram's own request to the webhook. (Calling out failed in production: from Singapore the connection took longer than Node allows, and people saw no answer.)
export interface TelegramApi { readonly configured: boolean; readonly botUsername: string; readonly secret: string }
export const noTelegram: TelegramApi = { configured: false, botUsername: '', secret: '' };

/** A Bot API method sent as the webhook's response body. */
export interface TgReply { method: 'sendMessage'; chat_id: number; text: string; reply_markup?: Record<string, unknown> }
/** What Olora reads from an update Telegram posts to the webhook. Everything else is ignored. */
export interface TgUpdate { message?: { chat?: { id?: number; type?: string }; from?: { id?: number }; text?: string; contact?: { phone_number?: string; user_id?: number } } }
