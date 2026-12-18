// A. Contact verification (email) and the one-time-code mechanism it shares with institutional-email verification.
// A code is 6 digits, stored only as a salted scrypt hash, valid 10 minutes, 5 attempts, single use; a new code invalidates the old one.
import { randomInt } from 'node:crypto';
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import { errFields } from '../introductions/logger.ts';
import { hashPassword, verifyPassword } from '../auth/password.ts';
import { asStr, fail, ok, withTx, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, isContactVerified, iso, sha256, validIds, verificationEvent } from './common.ts';
import type { Mailer } from './mailer.ts';

export const CODE_TTL_MIN = 10, CODE_COOLDOWN_S = 60, CODES_PER_DAY = 5, CODE_ATTEMPTS = 5;
export type CodePurpose = 'contact_email' | 'institution_email' | 'contact_phone' | 'password_add';
export interface CodeSent { expiresAt: string; resendAfter: string }

export class OneTimeCodes {
  private readonly pool: SocialPool;
  private readonly mailer: Mailer;
  private readonly log: Logger;
  constructor(pool: SocialPool, mailer: Mailer, log: Logger) { this.pool = pool; this.mailer = mailer; this.log = log; }

  async send(userId: string, purpose: CodePurpose, email: string, institutionId: string | null, subject: string): Promise<Out<CodeSent>> {
    if (!this.mailer.configured) return fail('DELIVERY_UNAVAILABLE');
    return this.issue(userId, purpose, email, institutionId, (code) => this.mailer.send({ to: email, subject, text: `Your Olora verification code is ${code}\n\nIt expires in ${CODE_TTL_MIN} minutes. If you did not ask for it, you can ignore this message.` }));
  }

  /** Make a code for `target` (an email address or a phone number) and hand it to `deliver`. Same limits for every channel. */
  async issue(userId: string, purpose: CodePurpose, email: string, institutionId: string | null, deliver: (code: string) => Promise<unknown>): Promise<Out<CodeSent>> {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const codeHash = await hashPassword(code); // CPU work before taking a connection
    const made = await withTx<Out<CodeSent & { id: string }>>(this.pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`otp:${userId}`]);
      const q = await c.query(
        `SELECT count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS day,
                count(*) FILTER (WHERE created_at > now() - make_interval(secs => $3::int))::int AS recent
           FROM verification_codes WHERE user_id = $1 AND purpose = $2`, [userId, purpose, CODE_COOLDOWN_S]);
      if (Number(q.rows[0]!.recent) > 0) return fail('COOLDOWN');
      if (Number(q.rows[0]!.day) >= CODES_PER_DAY) return fail('QUOTA_EXCEEDED');
      await c.query(`UPDATE verification_codes SET consumed_at = now() WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL`, [userId, purpose]);
      const r = await c.query(
        `INSERT INTO verification_codes (user_id, purpose, institution_id, target_hash, code_hash, expires_at)
         VALUES ($1,$2,$3,$4,$5, now() + make_interval(mins => $6::int)) RETURNING id, expires_at, created_at`, [userId, purpose, institutionId, sha256(email), codeHash, CODE_TTL_MIN]);
      const row = r.rows[0]!;
      return ok({ id: asStr(row.id), expiresAt: iso(row.expires_at)!, resendAfter: new Date(new Date(iso(row.created_at)!).getTime() + CODE_COOLDOWN_S * 1000).toISOString() });
    });
    if (!made.ok) return made;
    try {
      await deliver(code);
    } catch (e) {
      this.log.error('otp.delivery.failed', errFields(e));
      await this.pool.query(`DELETE FROM verification_codes WHERE id = $1`, [made.value.id]); // nothing arrived: do not charge the cooldown
      return fail('DELIVERY_UNAVAILABLE');
    }
    return ok({ expiresAt: made.value.expiresAt, resendAfter: made.value.resendAfter });
  }

  /**
   * Check a code inside the caller's transaction. A wrong guess RETURNS a failure (so the attempt counter commits); it never throws.
   * Success consumes the code, which makes replay impossible.
   */
  async consume(c: PgQueryable, userId: string, purpose: CodePurpose, code: string): Promise<Out<{ targetHash: string; institutionId: string | null }>> {
    const { rows } = await c.query(
      `SELECT id, code_hash, target_hash, institution_id, attempts, (expires_at <= now()) AS expired FROM verification_codes
        WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL FOR UPDATE`, [userId, purpose]);
    const r = rows[0];
    if (!r || r.expired === true || Number(r.attempts) >= CODE_ATTEMPTS) return fail('CODE_INVALID');
    if (!/^[0-9]{6}$/.test(code) || !(await verifyPassword(code, asStr(r.code_hash)))) {
      await c.query(`UPDATE verification_codes SET attempts = attempts + 1, consumed_at = CASE WHEN attempts + 1 >= $2 THEN now() END WHERE id = $1`, [r.id, CODE_ATTEMPTS]);
      return fail('CODE_INVALID');
    }
    await c.query(`UPDATE verification_codes SET consumed_at = now() WHERE id = $1`, [r.id]);
    return ok({ targetHash: asStr(r.target_hash), institutionId: r.institution_id === null ? null : asStr(r.institution_id) });
  }

  /** The live code for a purpose, so the UI can show expiry / resend status after a reload. */
  async pending(userId: string, purpose: CodePurpose): Promise<CodeSent | null> {
    const { rows } = await this.pool.query(`SELECT expires_at, created_at FROM verification_codes WHERE user_id = $1 AND purpose = $2 AND consumed_at IS NULL AND expires_at > now()`, [userId, purpose]);
    const r = rows[0];
    return r ? { expiresAt: iso(r.expires_at)!, resendAfter: new Date(new Date(iso(r.created_at)!).getTime() + CODE_COOLDOWN_S * 1000).toISOString() } : null;
  }
}

export interface ContactStatus {
  channel: 'email'; email: string; verified: boolean; method: 'email_code' | 'oauth_provider' | null; verifiedAt: string | null;
  deliveryAvailable: boolean; pendingCode: CodeSent | null; phone: { supported: false };
}

export class ContactService extends BaseService {
  private readonly codes: OneTimeCodes;
  private readonly mailer: Mailer;
  constructor(pool: SocialPool, mailer: Mailer, logger?: Logger) { super(pool, logger); this.mailer = mailer; this.codes = new OneTimeCodes(pool, mailer, this.log); }

  async status(userId: string): Promise<Out<ContactStatus>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('contact.status', async () => {
      const { rows } = await this.pool.query(
        `SELECT u.email, v.method, v.verified_at FROM users u
           LEFT JOIN contact_verifications v ON v.user_id = u.id AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')
          WHERE u.id = $1`, [userId]);
      const r = rows[0];
      if (!r) return fail('NOT_FOUND');
      return ok({ channel: 'email' as const, email: asStr(r.email), verified: r.method !== null, method: (r.method ?? null) as ContactStatus['method'], verifiedAt: iso(r.verified_at),
        deliveryAvailable: this.mailer.configured, pendingCode: r.method === null ? await this.codes.pending(userId, 'contact_email') : null, phone: { supported: false as const } });
    });
  }

  /** Send (or re-send) a code to the ACCOUNT'S OWN email address. The caller cannot choose the recipient. */
  async requestCode(userId: string): Promise<Out<CodeSent>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('contact.request', async () => {
      if (await isContactVerified(this.pool, userId)) return fail('ALREADY_EXISTS');
      const u = await this.pool.query(`SELECT email FROM users WHERE id = $1 AND account_status = 'active'`, [userId]);
      if (!u.rows[0]) return fail('NOT_FOUND');
      return this.codes.send(userId, 'contact_email', asStr(u.rows[0].email), null, 'Verify your Olora email');
    });
  }

  async verify(userId: string, code: string): Promise<Out<{ verified: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ verified: true }>('contact.verify', async (c) => {
      const used = await this.codes.consume(c, userId, 'contact_email', code);
      if (!used.ok) return used;
      const u = await c.query(`SELECT email FROM users WHERE id = $1 FOR SHARE`, [userId]);
      if (!u.rows[0] || sha256(asStr(u.rows[0].email)) !== used.value.targetHash) return fail('CODE_INVALID');
      await c.query(`INSERT INTO contact_verifications (user_id, channel, value_hash, method) VALUES ($1,'email',$2,'email_code')
        ON CONFLICT (user_id, channel) DO UPDATE SET value_hash = EXCLUDED.value_hash, method = EXCLUDED.method, verified_at = now()`, [userId, used.value.targetHash]);
      await verificationEvent(c, { userId, dimension: 'contact', event: 'email_verified', to: 'verified', actorId: userId });
      return ok({ verified: true as const });
    });
  }
}
