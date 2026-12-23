// Email codes before sign-in (new account, forgotten password), changing a password, and what a signed-in person can see about their sign-in.
//
// Rules this file keeps:
// - Starting a sign-up or a reset answers the same whether or not the address has an account. What differs is only the email.
// - No account exists until the code sent to the address is confirmed. Each attempt has its own random ticket.
// - A code is 6 digits, kept only as a salted scrypt hash, valid 10 minutes, 5 guesses, single use. Limits per address are in the database.
// - A new password ends every session. A reset also removes passkeys, so someone who got in cannot keep a way back.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { PgQueryable } from '../graph/pgStore.ts';
import { errFields, noopLogger, type Logger } from '../introductions/logger.ts';
import { asStr, withTx, type SocialPool } from '../social/db.ts';
import type { Mailer, MailMessage } from '../trust/mailer.ts';
import { securityNotice } from '../email/templates.ts';
import { hashPassword, verifyPassword } from './password.ts';
import { normalizeEmail, type Session } from './service.ts';

export const AUTH_CODE = { ttlMin: 10, attempts: 5, cooldownS: 45, perDay: 8, flowHours: 1 } as const;
export type CodePurpose = 'signup' | 'reset';
export type SecurityCode = 'INVALID_INPUT' | 'INVALID_CREDENTIALS' | 'CODE_INVALID' | 'COOLDOWN' | 'QUOTA_EXCEEDED' | 'DELIVERY_UNAVAILABLE' | 'SIGNUP_DISABLED'
  | 'EMAIL_TAKEN' | 'EXPIRED' | 'PASSWORD_SAME' | 'INTERNAL';
export type Sec<T> = { ok: true; value: T } | { ok: false; code: SecurityCode };
const fail = <T>(code: SecurityCode): Sec<T> => ({ ok: false, code });
const done = <T>(value: T): Sec<T> => ({ ok: true, value });
export interface Ticket { ticket: string; expiresInSeconds: number; resendInSeconds: number }

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
export const sha = (t: string) => createHash('sha256').update(t).digest('hex');
export const newTicket = () => randomBytes(32).toString('base64url');
export const TICKET = /^[A-Za-z0-9_-]{43}$/;
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const goodPassword = (pw: unknown, email = ''): pw is string => typeof pw === 'string' && pw.length >= 10 && pw.length <= 128 && pw.trim().length > 0 && pw.toLowerCase() !== email;
const ignore = 'If you did not ask for this, you can ignore this message.';

export interface SessionIssuer { issueSession(userId: string): Promise<Session>; /** Does this fresh Google sign-in belong to this very person? null = could not be asked. */ confirmGoogle?(userId: string, accessToken: string): Promise<boolean | null> }
export interface SecurityOptions { logger?: Logger; passwordSignup?: boolean; /** https origin for links in security emails (APP_BASE_URL); without it they stay plain text. */ appBaseUrl?: string }

export class AccountSecurityService {
  readonly pool: SocialPool;
  private readonly mailer: Mailer; private readonly sessions: SessionIssuer; private readonly log: Logger; private readonly base: string | null;
  readonly signupOpen: boolean;
  /** Mail that is sent without making the caller wait. Tests await it. */
  private pending: Promise<unknown> = Promise.resolve();
  constructor(pool: SocialPool, mailer: Mailer, sessions: SessionIssuer, o: SecurityOptions = {}) {
    this.pool = pool; this.mailer = mailer; this.sessions = sessions; this.log = o.logger ?? noopLogger; this.base = o.appBaseUrl ?? null; this.signupOpen = o.passwordSignup !== false;
  }
  /** Without a way to send mail there are no codes: sign-up works as before and there is no password reset. */
  get emailCodes(): boolean { return this.mailer.configured; }
  settled(): Promise<unknown> { return this.pending; }

  private async guard<T>(name: string, fn: () => Promise<Sec<T>>): Promise<Sec<T>> {
    try { return await fn(); } catch (e) { this.log.error(`security.${name}.failed`, errFields(e)); return fail('INTERNAL'); }
  }
  /** The same words as plain text plus a branded HTML version. */
  private secured(to: string, subject: string, lines: string[], tail: string): MailMessage {
    const text = lines.join('\n\n') + '\n\n' + tail;
    return this.base ? { to, subject, text, html: securityNotice(this.base, subject, lines).html } : { to, subject, text };
  }
  /** A notice about something that already happened, or a message whose failure must not show whether an account exists. */
  notify(msg: MailMessage): void {
    if (!this.mailer.configured) return;
    const p = this.mailer.send(msg).catch((e) => this.log.error('security.mail.failed', errFields(e)));
    this.pending = Promise.all([this.pending, p]);
  }
  private codeMail(purpose: CodePurpose, email: string, code: string): MailMessage {
    return purpose === 'signup'
      ? { to: email, subject: 'Your Olora sign-up code', text: `Your Olora code is ${code}\n\nEnter it to finish creating your account. It expires in ${AUTH_CODE.ttlMin} minutes. ${ignore}` }
      : { to: email, subject: 'Reset your Olora password', text: `Your Olora password reset code is ${code}\n\nIt expires in ${AUTH_CODE.ttlMin} minutes. ${ignore} Your password has not changed.` };
  }
  private readonly existingMail = (email: string): MailMessage => ({ to: email, subject: 'You already have an Olora account', text: `Someone asked to create an Olora account with this address, which already has one.\n\nSign in as usual. If you forgot your password, choose "Forgot password?". ${ignore}` });
  private readonly googleMail = (email: string): MailMessage => ({ to: email, subject: 'Signing in to Olora', text: `Someone asked to reset the Olora password for this address. Your account signs in with Google, so it has no password.\n\nChoose "Continue with Google". ${ignore}` });

  /** Cooldown and daily limit for one address, shared by every browser and server instance. Call inside a transaction. */
  private async allowance(c: PgQueryable, email: string, purpose: CodePurpose): Promise<'COOLDOWN' | 'QUOTA_EXCEEDED' | null> {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`authcode:${purpose}:${email}`]);
    await c.query(`DELETE FROM auth_codes WHERE created_at < now() - interval '24 hours'`);
    const { rows } = await c.query(`SELECT coalesce(sum(sends), 0)::int AS day, count(*) FILTER (WHERE sent_at > now() - make_interval(secs => $3::int))::int AS recent
       FROM auth_codes WHERE email = $1 AND purpose = $2`, [email, purpose, AUTH_CODE.cooldownS]);
    if (Number(rows[0]!.recent) > 0) return 'COOLDOWN';
    return Number(rows[0]!.day) >= AUTH_CODE.perDay ? 'QUOTA_EXCEEDED' : null;
  }

  private async open(purpose: CodePurpose, email: string, d: { name: string | null; passwordHash: string | null; decoy: boolean }, code: string): Promise<Sec<Ticket & { id: string }>> {
    const codeHash = await hashPassword(code), ticket = newTicket(); // CPU work before taking a connection
    return withTx<Sec<Ticket & { id: string }>>(this.pool, async (c) => {
      const no = await this.allowance(c, email, purpose);
      if (no) return fail(no);
      const r = await c.query(`INSERT INTO auth_codes (purpose, email, ticket_hash, display_name, password_hash, code_hash, decoy, expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(mins => $8::int)) RETURNING id`, [purpose, email, sha(ticket), d.name, d.passwordHash, codeHash, d.decoy, AUTH_CODE.ttlMin]);
      return done({ id: asStr(r.rows[0]!.id), ticket, expiresInSeconds: AUTH_CODE.ttlMin * 60, resendInSeconds: AUTH_CODE.cooldownS });
    });
  }

  startSignup(input: { email: string; password: string; displayName: string }): Promise<Sec<Ticket>> {
    return this.guard<Ticket>('signup_start', async () => {
      if (!this.signupOpen) return fail('SIGNUP_DISABLED');
      if (!this.mailer.configured) return fail('DELIVERY_UNAVAILABLE');
      const email = normalizeEmail(input.email), name = input.displayName.trim();
      if (email.length > 254 || !EMAIL.test(email) || !goodPassword(input.password, email) || name.length < 1 || name.length > 100) return fail('INVALID_INPUT');
      const passwordHash = await hashPassword(input.password);
      const taken = (await this.pool.query(`SELECT 1 FROM users WHERE email = $1`, [email])).rows.length > 0;
      const code = newCode();
      const made = await this.open('signup', email, { name, passwordHash, decoy: taken }, code);
      if (!made.ok) return made;
      const { id, ...ticket } = made.value;
      // Both cases send exactly one message and wait for it, so they take the same time and fail the same way.
      try { await this.mailer.send(taken ? this.existingMail(email) : this.codeMail('signup', email, code)); }
      catch (e) { this.log.error('security.mail.failed', errFields(e)); await this.pool.query(`DELETE FROM auth_codes WHERE id = $1`, [id]); return fail('DELIVERY_UNAVAILABLE'); }
      return done(ticket);
    });
  }

  startReset(emailIn: string): Promise<Sec<Ticket>> {
    return this.guard<Ticket>('reset_start', async () => {
      if (!this.mailer.configured) return fail('DELIVERY_UNAVAILABLE');
      const email = normalizeEmail(emailIn);
      if (email.length > 254 || !EMAIL.test(email)) return fail('INVALID_INPUT');
      const { rows } = await this.pool.query(`SELECT u.account_status, c.user_id IS NOT NULL AS has_password FROM users u LEFT JOIN user_credentials c ON c.user_id = u.id WHERE u.email = $1`, [email]);
      const found = rows[0], active = found && asStr(found.account_status) === 'active', real = !!active && found.has_password === true;
      const code = newCode();
      const made = await this.open('reset', email, { name: null, passwordHash: null, decoy: !real }, code);
      if (!made.ok) return made;
      const { id: _id, ...ticket } = made.value;
      // Not awaited: an address without an account is sent nothing, and the answer must not take longer for one that has.
      if (real) this.notify(this.codeMail('reset', email, code)); else if (active) this.notify(this.googleMail(email));
      return done(ticket);
    });
  }

  resend(ticket: string): Promise<Sec<Ticket>> {
    return this.guard<Ticket>('resend', async () => {
      if (!this.mailer.configured) return fail('DELIVERY_UNAVAILABLE');
      if (!TICKET.test(ticket)) return fail('EXPIRED');
      const code = newCode(), codeHash = await hashPassword(code);
      const r = await withTx<Sec<{ purpose: CodePurpose; email: string; decoy: boolean }>>(this.pool, async (c) => {
        const q = await c.query(`SELECT id, purpose, email, decoy FROM auth_codes WHERE ticket_hash = $1 AND consumed_at IS NULL AND created_at > now() - make_interval(hours => $2::int)`, [sha(ticket), AUTH_CODE.flowHours]);
        const row = q.rows[0];
        if (!row) return fail('EXPIRED');
        const purpose = asStr(row.purpose) as CodePurpose, email = asStr(row.email);
        const no = await this.allowance(c, email, purpose);
        if (no) return fail(no);
        await c.query(`UPDATE auth_codes SET code_hash = $2, attempts = 0, sends = sends + 1, sent_at = now(), expires_at = now() + make_interval(mins => $3::int) WHERE id = $1`, [row.id, codeHash, AUTH_CODE.ttlMin]);
        return done({ purpose, email, decoy: row.decoy === true });
      });
      if (!r.ok) return r;
      const { purpose, email, decoy } = r.value;
      if (!decoy) this.notify(this.codeMail(purpose, email, code)); else if (purpose === 'signup') this.notify(this.existingMail(email));
      return done({ ticket, expiresInSeconds: AUTH_CODE.ttlMin * 60, resendInSeconds: AUTH_CODE.cooldownS });
    });
  }

  /** Locks the attempt and checks a guess. A wrong guess RETURNS a failure so that the counter is committed. */
  private async check(c: PgQueryable, purpose: CodePurpose, ticket: string, code: string): Promise<Sec<{ id: string; email: string; name: string; passwordHash: string }>> {
    if (!TICKET.test(ticket)) return fail('CODE_INVALID');
    const { rows } = await c.query(`SELECT id, email, display_name, password_hash, code_hash, decoy, attempts, (expires_at <= now()) AS expired FROM auth_codes
      WHERE ticket_hash = $1 AND purpose = $2 AND consumed_at IS NULL FOR UPDATE`, [sha(ticket), purpose]);
    const r = rows[0];
    if (!r || r.expired === true || Number(r.attempts) >= AUTH_CODE.attempts) return fail('CODE_INVALID');
    const right = /^[0-9]{6}$/.test(code) && (await verifyPassword(code, asStr(r.code_hash)));
    if (!right || r.decoy === true) {
      await c.query(`UPDATE auth_codes SET attempts = least(attempts + 1, 5) WHERE id = $1`, [r.id]);
      return fail('CODE_INVALID');
    }
    return done({ id: asStr(r.id), email: asStr(r.email), name: String(r.display_name ?? ''), passwordHash: String(r.password_hash ?? '') });
  }
  private async confirmedEmail(c: PgQueryable, userId: string, email: string): Promise<void> {
    await c.query(
      `WITH ins AS (INSERT INTO contact_verifications (user_id, channel, value_hash, method) VALUES ($1,'email',$2,'email_code')
          ON CONFLICT (user_id, channel) DO UPDATE SET value_hash = EXCLUDED.value_hash, method = EXCLUDED.method, verified_at = now() RETURNING user_id)
       INSERT INTO verification_events (user_id, dimension, event, to_status, actor_id) SELECT user_id, 'contact', 'email_verified', 'verified', user_id FROM ins`, [userId, sha(email)]);
  }

  finishSignup(ticket: string, code: string): Promise<Sec<Session>> {
    return this.guard<Session>('signup_finish', async () => {
      if (!this.signupOpen) return fail('SIGNUP_DISABLED');
      let made: Sec<string>;
      try {
        made = await withTx<Sec<string>>(this.pool, async (c) => {
          const a = await this.check(c, 'signup', ticket, code);
          if (!a.ok) return a;
          const u = await c.query(`INSERT INTO users (email, display_name) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [a.value.email, a.value.name]);
          await c.query(`UPDATE auth_codes SET consumed_at = now() WHERE email = $1 AND purpose = 'signup' AND consumed_at IS NULL`, [a.value.email]);
          // Created meanwhile (for example with Google). Saying so is safe: this person has just proved the address is theirs.
          if (!u.rows[0]) return fail('EMAIL_TAKEN');
          const id = asStr(u.rows[0].id);
          await c.query(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1,$2)`, [id, a.value.passwordHash]);
          await this.confirmedEmail(c, id, a.value.email);
          return done(id);
        });
      } catch (e) { if ((e as { code?: string }).code === '23505') return fail('EMAIL_TAKEN'); throw e; }
      if (!made.ok) return made;
      this.log.info('security.signup.finished', { userId: made.value });
      return done(await this.sessions.issueSession(made.value));
    });
  }

  finishReset(ticket: string, code: string, password: string): Promise<Sec<Session>> {
    return this.guard<Session>('reset_finish', async () => {
      if (!goodPassword(password)) return fail('INVALID_INPUT'); // before the code is looked at: a short password must not use up a guess
      const hash = await hashPassword(password);
      const made = await withTx<Sec<{ userId: string; email: string }>>(this.pool, async (c) => {
        const a = await this.check(c, 'reset', ticket, code);
        if (!a.ok) return a;
        const u = await c.query(`SELECT u.id FROM users u JOIN user_credentials cr ON cr.user_id = u.id WHERE u.email = $1 AND u.account_status = 'active' FOR UPDATE OF cr`, [a.value.email]);
        await c.query(`UPDATE auth_codes SET consumed_at = now() WHERE email = $1 AND purpose = 'reset' AND consumed_at IS NULL`, [a.value.email]);
        if (!u.rows[0]) return fail('CODE_INVALID');
        const id = asStr(u.rows[0].id);
        await c.query(`UPDATE user_credentials SET password_hash = $2 WHERE user_id = $1`, [id, hash]);
        await c.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
        await c.query(`DELETE FROM passkeys WHERE user_id = $1`, [id]);
        await c.query(`DELETE FROM webauthn_challenges WHERE user_id = $1`, [id]);
        await this.confirmedEmail(c, id, a.value.email);
        return done({ userId: id, email: a.value.email });
      });
      if (!made.ok) return made;
      this.notify(this.secured(made.value.email, 'Your Olora password was changed', ['Your Olora password was reset. Every device was signed out and saved passkeys were removed.'], 'If this was not you, reset your password again now and check who can read your email.'));
      this.log.info('security.password.reset', { userId: made.value.userId });
      return done(await this.sessions.issueSession(made.value.userId));
    });
  }

  /** The current session stays; every other one ends. */
  changePassword(userId: string, token: string, current: string, next: string): Promise<Sec<{ signedOut: number }>> {
    return this.guard<{ signedOut: number }>('password_change', async () => {
      const { rows } = await this.pool.query(`SELECT u.email, c.password_hash FROM users u JOIN user_credentials c ON c.user_id = u.id WHERE u.id = $1`, [userId]);
      const r = rows[0];
      if (!r) return fail('INVALID_CREDENTIALS');
      const email = asStr(r.email), old = asStr(r.password_hash);
      if (!goodPassword(next, email)) return fail('INVALID_INPUT');
      if (!(await verifyPassword(current, old))) return fail('INVALID_CREDENTIALS');
      if (current === next) return fail('PASSWORD_SAME');
      const hash = await hashPassword(next);
      const out = await withTx<Sec<{ signedOut: number }>>(this.pool, async (c) => {
        // Only if nobody changed it in between.
        const u = await c.query(`UPDATE user_credentials SET password_hash = $2 WHERE user_id = $1 AND password_hash = $3 RETURNING user_id`, [userId, hash, old]);
        if (!u.rows[0]) return fail('INVALID_CREDENTIALS');
        const s = await c.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND token_hash <> $2 RETURNING id`, [userId, sha(token)]);
        return done({ signedOut: s.rows.length });
      });
      if (out.ok) this.notify(this.secured(email, 'Your Olora password was changed', ['Your Olora password was changed and your other devices were signed out.'], 'If this was not you, choose "Forgot password?" on the sign-in screen now.'));
      return out;
    });
  }
}
