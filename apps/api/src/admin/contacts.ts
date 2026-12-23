// A member's own contact number. Unverified. Only the member and administrators can read it (admin/members.ts).
import { BaseService, newToken, sha256, validIds, verificationEvent } from '../trust/common.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import type { Logger } from '../introductions/logger.ts';
import { OneTimeCodes, type CodeSent } from '../trust/contact.ts';
import { isContactVerified } from '../trust/common.ts';
import { goodPassword } from '../auth/security.ts';
import { hashPassword } from '../auth/password.ts';
import type { Texter } from '../trust/texter.ts';
import type { TelegramApi, TgReply, TgUpdate } from '../trust/telegram.ts';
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
      return this.codes.send(userId, 'password_add', asStr(u.rows[0].email), null);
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
      await this.pool.query(`DELETE FROM telegram_links l WHERE l.user_id = $1 AND l.expires_at = 'infinity' AND NOT EXISTS (SELECT 1 FROM user_contacts u WHERE u.user_id = $1 AND u.verified_at IS NOT NULL)`, [userId]); // the remembered Telegram account belongs to the old number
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
      await this.pool.query('DELETE FROM telegram_links WHERE user_id = $1 AND expires_at <= now()', [userId]); // links still open stay valid: asking twice must not break the chat that is already open
      const token = newToken().slice(0, 40);
      const r = await this.pool.query(`INSERT INTO telegram_links (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '30 minutes') RETURNING expires_at`, [sha256(token), userId]);
      return ok({ url: `https://t.me/${this.tg.botUsername}?start=${token}`, expiresAt: new Date(String(r.rows[0]!.expires_at)).toISOString() });
    });
  }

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

  /** The Telegram account that verified a number is remembered with it, so the bot can say "already verified" at once. Gone when the number is changed or removed, or the account is deleted. */
  private async remember(c: PgQueryable, userId: string, telegramId: number): Promise<void> {
    await c.query(`INSERT INTO telegram_links (token_hash, user_id, telegram_user_id, expires_at) VALUES ($1,$2,$3,'infinity') ON CONFLICT DO NOTHING`, [sha256(newToken()), userId, telegramId]);
  }

  /**
   * One update from Telegram. Never throws. Returns the member whose number was just confirmed (so the caller can rebuild their matching token), or null, and the one message to answer with.
   * The answer goes back as the body of Telegram's own request (https://core.telegram.org/bots/api#making-requests-when-getting-updates): no second connection, so nothing that can time out or be refused.
   */
  async onTelegramUpdate(u: TgUpdate): Promise<{ confirmed: string | null; reply: TgReply | null }> {
    const m = u.message, chat = m?.chat?.id, from = m?.from?.id, nothing = { confirmed: null, reply: null };
    if (!m || m.chat?.type !== 'private' || typeof chat !== 'number' || typeof from !== 'number') return nothing;
    const say = (text: string, markup?: Record<string, unknown>) => ({ confirmed: null, reply: { method: 'sendMessage' as const, chat_id: chat, text, ...(markup ? { reply_markup: markup } : {}) } });
    const remove = { remove_keyboard: true }, share = { keyboard: [[{ text: '📱 Share my number', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
    const again = 'Open Olora, go to Profile → Verification → Mobile number, and tap “Confirm with Telegram”.\n\nheyolora.com';
    // One read answers everything the bot needs to know about this Telegram account: the link it has open, or the verified number it is remembered for.
    const mine = async () => (await this.pool.query(`SELECT l.user_id, u.phone, u.verified_at IS NOT NULL AS verified FROM telegram_links l JOIN user_contacts u ON u.user_id = l.user_id WHERE l.telegram_user_id = $1 AND l.expires_at > now()`, [from])).rows[0];
    const ends = (phone: unknown) => `the number ending in ${asStr(phone).slice(-2)}`, known = (phone: unknown) => say(`✅ You are all set: ${ends(phone)} is already verified on Olora. There is nothing more to do.`, remove);
    try {
      const text = typeof m.text === 'string' ? m.text.trim() : '', start = /^\/start(?:@\w+)?(?:\s+([A-Za-z0-9_-]{20,64}))?$/.exec(text);
      if (start?.[1]) {
        // One link belongs to the first Telegram account that opens it; a second account (or a replay) cannot take it over.
        const token = sha256(start[1]), claim = `UPDATE telegram_links SET telegram_user_id = $2 WHERE token_hash = $1 AND expires_at > now() AND (telegram_user_id IS NULL OR telegram_user_id = $2) RETURNING user_id`;
        await this.pool.query(claim, [token, from]).catch(async (e) => {
          if ((e as { code?: string }).code !== '23505') throw e;
          // This account has an earlier link open, or is remembered for another number: the newest link a person opens wins, so nobody has to wait for an old one to run out.
          await this.tx<true>('contact.phone.telegram.claim', async (c) => {
            await c.query(`DELETE FROM telegram_links WHERE telegram_user_id = $1 AND EXISTS (SELECT 1 FROM telegram_links n WHERE n.token_hash = $2 AND n.expires_at > now() AND n.telegram_user_id IS NULL)`, [from, token]);
            await c.query(claim, [token, from]); return ok(true as const);
          });
        });
      }
      if (!m.contact) {
        const link = await mine();
        if (link?.verified === true) return known(link.phone);
        if (link) return say(`Tap the button below to confirm ${ends(link.phone)}.\n\nOlora only compares it with the number you saved.`, share);
        return start?.[1] ? say(`This link was already used or has run out.\n\n${again}`, remove) : say(`Hi! This bot verifies your mobile number for Olora.\n\nAlready done it? Tap the button and I will check.\nNew here? ${again}`, share);
      }
      if (m.contact.user_id !== from) return say('Please use the “Share my number” button. A contact card cannot confirm a number.', share); // someone else's contact proves nothing
      const link = await mine(), digits = String(m.contact.phone_number ?? '').replace(/\D/g, ''), shared = normalizePhone(`+${digits}`);
      if (!link || link.verified === true) { // no link open: is this number, which Telegram says is theirs, verified already? Then remember the account from now on.
        const held = shared === null ? undefined : (await this.pool.query('SELECT user_id, phone FROM user_contacts WHERE phone = $1 AND verified_at IS NOT NULL', [shared])).rows[0];
        if (!held) return say(`This number is not verified on Olora yet.\n\n${again}`, remove);
        if (!link) await this.remember(this.pool, asStr(held.user_id), from);
        return known(held.phone);
      }
      const saved = asStr(link.phone), uid = asStr(link.user_id);
      const differs = `This Telegram account uses the number ending in ${digits.slice(-2)}, but the one saved in Olora ends in ${saved.slice(-2)}.\n\nChange the number in Olora to match, or use the Telegram account of the saved number.`;
      if (shared === null || shared !== saved) return say(differs, remove);
      if (await this.takenByAnother(uid, shared)) return say('This number is already verified on another Olora account, so it cannot be used here.', remove);
      // The confirmation and its history entry commit together; a repeat of the same message adds no second event.
      const done = await this.tx<boolean>('contact.phone.telegram.verify', async (c) => { const yes = await this.completePhone(c, uid, shared, 'telegram'); if (yes) await this.remember(c, uid, from); return ok(yes); });
      if (!done.ok) return done.code === 'ALREADY_EXISTS' ? say('This number is already verified on another Olora account, so it cannot be used here.', remove) : say('Something went wrong on our side. Please tap the button once more.', share);
      if (!done.value) return say(differs, remove);
      return { ...say('✅ Your number is verified. You can go back to Olora.', remove), confirmed: uid };
    } catch (e) { this.log.error('contact.phone.telegram.update', { message: e instanceof Error ? e.message : 'unknown' }); return say('Something went wrong on our side. Please try again in a minute.'); }
  }
}
