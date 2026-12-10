// A member's own contact number. Unverified. Only the member and administrators can read it (admin/members.ts).
import { BaseService, newToken, sha256, validIds, verificationEvent } from '../trust/common.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import type { Logger } from '../introductions/logger.ts';
import { OneTimeCodes, type CodeSent } from '../trust/contact.ts';
import { isContactVerified } from '../trust/common.ts';
import { goodPassword } from '../auth/security.ts';
import { hashPassword } from '../auth/password.ts';
import type { Texter } from '../trust/texter.ts';
import type { TelegramApi, TgUpdate } from '../trust/telegram.ts';
import type { PgQueryable } from '../graph/pgStore.ts';

export interface SetupState { email: { required: boolean; done: boolean; hint: string }; phone: { required: boolean; done: boolean; hasNumber: boolean }; password: { required: boolean; done: boolean }; complete: boolean }
export interface OwnPhone { phone: string | null; verified: boolean; deliveryAvailable: boolean; telegramAvailable: boolean; pendingCode: CodeSent | null }
import { normalizePhone } from '../phone.ts';
export { normalizePhone };

export class OwnContactService extends BaseService {
  private readonly texter: Texter;
  private readonly codes: OneTimeCodes;
  private readonly tg: TelegramApi;
  constructor(pool: SocialPool, texter: Texter, mailerForCodes: ConstructorParameters<typeof OneTimeCodes>[1], tg: TelegramApi, logger?: Logger) { super(pool, logger); this.texter = texter; this.tg = tg; this.codes = new OneTimeCodes(pool, mailerForCodes, this.log); }

  private async view(userId: string): Promise<OwnPhone> {
    const { rows } = await this.pool.query('SELECT phone, verified_at FROM user_contacts WHERE user_id = $1', [userId]);
    const r = rows[0], phone = r ? asStr(r.phone) : null, verified = !!r && r.verified_at !== null;
    return { phone, verified, deliveryAvailable: this.texter.configured, telegramAvailable: this.tg.configured, pendingCode: phone && !verified ? await this.codes.pending(userId, 'contact_phone') : null };
  }

  /**
   * What this member still has to do before using the app: confirm the email, confirm a phone number, add a password.
   * A step is required only when this server can really deliver it (mail for the email and the password code; a text provider or the
   * Telegram bot for the number), so a missing provider never locks anyone out.
   */
  async setup(userId: string, caps: { mail: boolean; enforce: boolean }): Promise<Out<SetupState>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('account.setup', async () => ok(await this.setupView(userId, caps)));
  }
  private async setupView(userId: string, caps: { mail: boolean; enforce: boolean }): Promise<SetupState> {
    const [ph, emailOk, cred, em] = await Promise.all([this.view(userId), isContactVerified(this.pool, userId), this.pool.query('SELECT 1 FROM user_credentials WHERE user_id = $1', [userId]), this.pool.query('SELECT email FROM users WHERE id = $1', [userId])]);
    const addr = em.rows[0] ? asStr(em.rows[0].email) : '', at = addr.lastIndexOf('@'), hint = at > 0 ? addr[0] + '***' + addr.slice(at) : '';
    const phoneChannel = ph.deliveryAvailable || ph.telegramAvailable, hasPassword = cred.rows.length > 0;
    const steps = { email: { required: caps.enforce && caps.mail, done: emailOk, hint }, phone: { required: caps.enforce && phoneChannel, done: ph.verified, hasNumber: ph.phone !== null }, password: { required: caps.enforce && caps.mail, done: hasPassword } };
    return { ...steps, complete: (!steps.email.required || steps.email.done) && (!steps.phone.required || steps.phone.done) && (!steps.password.required || steps.password.done) };
  }

  /** A one-time code to the ACCOUNT'S OWN email, needed to add a password. Anyone holding only a stolen session cannot read it. */
  async passwordCode(userId: string): Promise<Out<CodeSent>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('account.password.code', async () => {
      const u = await this.pool.query(`SELECT u.email, (SELECT count(*) FROM user_credentials c WHERE c.user_id = u.id)::int AS has FROM users u WHERE u.id = $1 AND u.account_status = 'active'`, [userId]);
      if (!u.rows[0]) return fail('NOT_FOUND');
      if (Number(u.rows[0].has) > 0) return fail('ALREADY_EXISTS');
      return this.codes.send(userId, 'password_add', asStr(u.rows[0].email), null, 'Your Olora code to add a password');
    });
  }

  async addPassword(userId: string, code: string, password: string, caps: { mail: boolean; enforce: boolean }): Promise<Out<SetupState>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const em = await this.pool.query('SELECT email FROM users WHERE id = $1', [userId]);
    if (!em.rows[0]) return fail('NOT_FOUND');
    const email = asStr(em.rows[0].email);
    if (!goodPassword(password, email)) return fail('INVALID_INPUT');
    const hash = await hashPassword(password); // CPU work before taking a connection
    const done = await this.tx<true>('account.password.add', async (c) => {
      const used = await this.codes.consume(c, userId, 'password_add', code);
      if (!used.ok) return used;
      if (used.value.targetHash !== sha256(email)) return fail('CODE_INVALID');
      const ins = await c.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1,$2) ON CONFLICT (user_id) DO NOTHING RETURNING user_id', [userId, hash]);
      if (!ins.rows[0]) return fail('ALREADY_EXISTS');
      // Receiving the code at the account's own address also proves the address.
      await c.query(`INSERT INTO contact_verifications (user_id, channel, value_hash, method) VALUES ($1,'email',$2,'email_code') ON CONFLICT (user_id, channel) DO UPDATE SET value_hash = EXCLUDED.value_hash, method = EXCLUDED.method, verified_at = now()`, [userId, used.value.targetHash]);
      return ok(true as const);
    });
    if (!done.ok) return done;
    return ok(await this.setupView(userId, caps));
  }

  async get(userId: string): Promise<Out<OwnPhone>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('contact.phone.get', async () => ok(await this.view(userId)));
  }

  /** `null` removes the number. A different number is unverified again; saving the same one changes nothing. */
  async set(userId: string, raw: string | null): Promise<Out<OwnPhone>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const phone = raw === null ? null : normalizePhone(raw);
    if (raw !== null && phone === null) return fail('INVALID_INPUT');
    return this.guard('contact.phone.set', async () => {
      if (phone !== null && await this.takenByAnother(userId, phone)) return fail('ALREADY_EXISTS'); // say so now, before any code or Telegram step
      if (phone === null) await this.pool.query('DELETE FROM user_contacts WHERE user_id = $1', [userId]);
      else await this.pool.query('INSERT INTO user_contacts (user_id, phone) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET verified_at = CASE WHEN user_contacts.phone = EXCLUDED.phone THEN user_contacts.verified_at ELSE NULL END, phone = EXCLUDED.phone, updated_at = now()', [userId, phone]);
      return ok(await this.view(userId));
    });
  }

  /** True when ANOTHER account has already confirmed this number. A number may be saved by many, but only one account can hold it confirmed. */
  private async takenByAnother(userId: string, phone: string): Promise<boolean> {
    return (await this.pool.query('SELECT 1 FROM user_contacts WHERE phone = $1 AND verified_at IS NOT NULL AND user_id <> $2 LIMIT 1', [phone, userId])).rows.length > 0;
  }

  /** Text a six-digit code to the saved number. */
  async requestCode(userId: string): Promise<Out<CodeSent>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    if (!this.texter.configured) return fail('DELIVERY_UNAVAILABLE');
    return this.guard('contact.phone.code', async () => {
      const { rows } = await this.pool.query('SELECT phone, verified_at FROM user_contacts WHERE user_id = $1', [userId]);
      if (!rows[0]) return fail('INVALID_INPUT');
      if (rows[0].verified_at !== null) return fail('INVALID_INPUT');
      const phone = asStr(rows[0].phone);
      if (await this.takenByAnother(userId, phone)) return fail('ALREADY_EXISTS');
      return this.codes.issue(userId, 'contact_phone', phone, null, (code) => this.texter.send(phone, code));
    });
  }

  async verify(userId: string, code: string): Promise<Out<OwnPhone>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<OwnPhone>('contact.phone.verify', async (c) => {
      const cur = await c.query('SELECT phone FROM user_contacts WHERE user_id = $1 FOR UPDATE', [userId]);
      if (!cur.rows[0]) return fail('INVALID_INPUT');
      const used = await this.codes.consume(c, userId, 'contact_phone', code);
      if (!used.ok) return used;
      if (used.value.targetHash !== sha256(asStr(cur.rows[0].phone))) return fail('CODE_INVALID'); // the number changed after the code was sent
      await this.completePhone(c, userId, asStr(cur.rows[0].phone), 'sms');
      return ok({ phone: asStr(cur.rows[0].phone), verified: true, deliveryAvailable: this.texter.configured, telegramAvailable: this.tg.configured, pendingCode: null });
    });
  }

  /** A one-time link (valid 30 minutes) to Olora's bot. The token is shown once and only its hash is stored. */
  async telegramLink(userId: string): Promise<Out<{ url: string; expiresAt: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    if (!this.tg.configured) return fail('DELIVERY_UNAVAILABLE');
    return this.guard('contact.phone.telegram', async () => {
      const { rows } = await this.pool.query('SELECT phone, verified_at FROM user_contacts WHERE user_id = $1', [userId]);
      if (!rows[0] || rows[0].verified_at !== null) return fail('INVALID_INPUT');
      if (await this.takenByAnother(userId, asStr(rows[0].phone))) return fail('ALREADY_EXISTS');
      await this.pool.query('DELETE FROM telegram_links WHERE user_id = $1', [userId]);
      const token = newToken().slice(0, 40);
      const r = await this.pool.query(`INSERT INTO telegram_links (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '30 minutes') RETURNING expires_at`, [sha256(token), userId]);
      return ok({ url: `https://t.me/${this.tg.botUsername}?start=${token}`, expiresAt: new Date(String(r.rows[0]!.expires_at)).toISOString() });
    });
  }

  /** One update from Telegram. Never throws: Telegram retries anything but a 200, and a retry would change nothing. */
  /**
   * The ONE place a phone number becomes verified, for SMS and for Telegram alike. Runs inside the caller's transaction:
   * locks the row, sets verified_at, drops any pending Telegram link, and writes ONE history event, and only when the number was not already verified,
   * so a retried webhook or a repeated request adds nothing. Returns false if the saved number is not `phone` any more. Rebuilding the matching token happens
   * after commit, in the route (FindingService.ensureTokens), and only if the member opted in.
   */
  private async completePhone(c: PgQueryable, userId: string, phone: string, method: 'sms' | 'telegram'): Promise<boolean> {
    const was = await c.query('SELECT verified_at FROM user_contacts WHERE user_id = $1 AND phone = $2 FOR UPDATE', [userId, phone]);
    if (!was.rows[0]) return false;
    if (was.rows[0].verified_at != null) return true; // already verified: idempotent, no second event
    await c.query('UPDATE user_contacts SET verified_at = now() WHERE user_id = $1 AND phone = $2', [userId, phone]);
    await c.query('DELETE FROM telegram_links WHERE user_id = $1', [userId]);
    await verificationEvent(c, { userId, dimension: 'contact', event: `phone_verified_${method}`, from: 'unverified', to: 'verified', actorId: userId });
    return true;
  }

  /** Returns the id of the member whose phone was just confirmed (so the caller can rebuild their matching token), or null. */
  async onTelegramUpdate(u: TgUpdate): Promise<string | null> {
    const m = u.message, chat = m?.chat?.id, from = m?.from?.id;
    if (!m || m.chat?.type !== 'private' || typeof chat !== 'number' || typeof from !== 'number') return null;
    const say = (text: string, extra: Record<string, unknown> = {}) => this.tg.call('sendMessage', { chat_id: chat, text, ...extra }).catch((e) => { this.log.warn('contact.phone.telegram.send', { message: e instanceof Error ? e.message : 'unknown' }); });
    try {
      const start = typeof m.text === 'string' ? /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{20,64}))?$/.exec(m.text.trim()) : null;
      if (start) {
        const token = start[1];
        // One link belongs to the first Telegram account that opens it; a second account (or a replay) cannot take it over.
        let hit: { rows: unknown[] } = { rows: [] };
        if (token) {
          await this.pool.query(`DELETE FROM telegram_links WHERE telegram_user_id = $1 AND token_hash <> $2 AND expires_at <= now()`, [from, sha256(token)]); // an old, expired claim by this account must not block a new one
          try { hit = await this.pool.query(`UPDATE telegram_links SET telegram_user_id = $2 WHERE token_hash = $1 AND expires_at > now() AND (telegram_user_id IS NULL OR telegram_user_id = $2) RETURNING user_id`, [sha256(token), from]); }
          catch (e) { if ((e as { code?: string }).code === '23505') { await say('This Telegram account is already linked to another Olora confirmation. Finish or wait for that one to expire.'); return null; } throw e; }
        }
        if (!hit.rows[0]) { await say('This link has expired. Open Olora and choose "Confirm with Telegram" again.'); return null; }
        await say('Tap the button to share your phone number with Olora. Olora only checks it against the number you saved.', { reply_markup: { keyboard: [[{ text: 'Share my number', request_contact: true }]], one_time_keyboard: true, resize_keyboard: true } });
        return null;
      }
      const c = m.contact;
      if (!c) return null;
      const remove = { reply_markup: { remove_keyboard: true } };
      if (c.user_id !== from) { await say('Please share your own number with the button, not a contact card.', remove); return null; } // someone else's contact proves nothing
      const link = await this.pool.query(`SELECT l.user_id, l.token_hash, u.phone FROM telegram_links l JOIN user_contacts u ON u.user_id = l.user_id WHERE l.telegram_user_id = $1 AND l.expires_at > now() ORDER BY l.created_at DESC LIMIT 1`, [from]);
      if (!link.rows[0]) { await say('This link has expired. Open Olora and choose "Confirm with Telegram" again.', remove); return null; }
      const shared = normalizePhone(`+${String(c.phone_number ?? '').replace(/^\+/, '')}`);
      if (shared === null || shared !== asStr(link.rows[0].phone)) { await say('That is not the number saved in your Olora account, so nothing was confirmed.', remove); return null; }
      const uid = asStr(link.rows[0].user_id);
      // The confirmation and its history entry commit together; a repeat of the same message adds no second event.
      const done = await this.tx<boolean>('contact.phone.telegram.verify', async (c) => ok(await this.completePhone(c, uid, shared, 'telegram')));
      if (!done.ok || !done.value) { await say('That is not the number saved in your Olora account, so nothing was confirmed.', remove); return null; }
      await say('Your number is confirmed. You can go back to Olora.', remove);
      return uid;
    } catch (e) { this.log.error('contact.phone.telegram.update', { message: e instanceof Error ? e.message : 'unknown' }); return null; }
    return null;
  }
}
