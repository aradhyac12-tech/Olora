// Accounts and sessions on PostgreSQL. Tokens are random 256-bit values shown to the client ONCE; only their SHA-256 is stored.
import { createHash, randomBytes } from 'node:crypto';
import type { PgPoolLike, PgQueryable } from '../graph/pgStore.ts';
import { classifyDbError, errFields, noopLogger } from '../introductions/logger.ts';
import type { Logger } from '../introductions/logger.ts';
import { hashPassword, verifyPassword } from './password.ts';

export type AuthErrorCode = 'INVALID_INPUT' | 'EMAIL_TAKEN' | 'INVALID_CREDENTIALS' | 'OAUTH_DISABLED' | 'INTERNAL';
export type AuthResult<T> = { ok: true; value: T } | { ok: false; code: AuthErrorCode; detail?: string };
export interface Session { token: string; userId: string; expiresAt: Date; }
import { grantListedAdmins } from '../admin/grant.ts';
/** Verified external identity. Must only come from asking the identity provider itself (never from decoding a token locally). */
export interface ExternalIdentity { subject: string; email: string; emailVerified: boolean; displayName: string; viaGoogle: boolean; }
export type IdentityVerifier = (accessToken: string) => Promise<ExternalIdentity | null>;
export interface AuthOptions { sessionTtlMs?: number; now?: () => Date; logger?: Logger; /** Supabase identity check; when absent OAuth login is disabled. */ oauthVerifier?: IdentityVerifier; /** Google-verified addresses that become administrators when they sign in. */ adminEmails?: readonly string[]; }
export type AuthPool = PgPoolLike & PgQueryable;

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const fail = <T>(code: AuthErrorCode): AuthResult<T> => ({ ok: false, code });
/** INTERNAL with a coarse, non-sensitive `stage:reason` (never a message, host, user or row value) so a client diagnostic can tell WHICH hop failed. */
function internal<T>(stage: 'register' | 'login' | 'verify' | 'db', e: unknown): AuthResult<T> {
  const o = (e ?? {}) as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
  let reason: string = classifyDbError(e);
  if (stage === 'verify') {
    const msg = typeof o.message === 'string' ? o.message : '';
    const m = /^supabase_http_(\d{3})$/.exec(msg);
    reason = m ? `supabase_http_${m[1]}` : o.name === 'TimeoutError' || o.name === 'AbortError' ? 'supabase_timeout' : o.name === 'TypeError' ? 'supabase_unreachable' : 'other';
  } else if (reason === 'other' && typeof o.code === 'string' && /^[0-9A-Z]{5}$/.test(o.code)) reason = `sqlstate_${o.code}`;
  return { ok: false, code: 'INTERNAL', detail: `${stage}:${reason}` };
}
export const normalizeEmail = (e: unknown) => (typeof e === 'string' ? e.trim().toLowerCase() : '');

/** What this device registered for notifications; both optional. */
export interface PushIds { deviceToken?: string; webEndpoint?: string }
export class AuthService {
  private readonly pool: AuthPool; private readonly ttl: number; private readonly clock: () => Date; private readonly log: Logger; private readonly oauth: IdentityVerifier | null;
  private readonly admins: readonly string[];
  private dummy: Promise<string> | null = null; // verified against when the email is unknown, so unknown-user and wrong-password take the same time
  constructor(pool: AuthPool, o: AuthOptions = {}) { this.pool = pool; this.ttl = o.sessionTtlMs ?? 30 * 86_400_000; this.clock = o.now ?? (() => new Date()); this.log = o.logger ?? noopLogger; this.oauth = o.oauthVerifier ?? null; this.admins = o.adminEmails ?? []; }

  async register(input: { email: string; password: string; displayName: string }): Promise<AuthResult<{ userId: string }>> {
    const email = normalizeEmail(input.email); const name = typeof input.displayName === 'string' ? input.displayName.trim() : '';
    const pw = input.password;
    if (email.length > 254 || !EMAIL.test(email) || typeof pw !== 'string' || pw.length < 10 || pw.length > 128 || name.length < 1 || name.length > 100) return fail('INVALID_INPUT');
    try {
      const hash = await hashPassword(pw); // CPU work happens BEFORE taking a connection
      const c = await this.pool.connect(); let err: unknown;
      try {
        await c.query('BEGIN');
        const u = await c.query(`INSERT INTO users (email, display_name) VALUES ($1,$2) RETURNING id`, [email, name]);
        const id = String(u.rows[0]!.id);
        await c.query(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1,$2)`, [id, hash]);
        await c.query(`INSERT INTO notification_outbox (event_type, recipient_user_id, payload) VALUES ('welcome', $1, '{}'::jsonb) ON CONFLICT DO NOTHING`, [id]); // the welcome email, sent after commit by the outbox
        await c.query('COMMIT');
        this.log.info('auth.registered', { userId: id });
        return { ok: true, value: { userId: id } };
      } catch (e) { err = e; try { await c.query('ROLLBACK'); } catch { /* discarded below */ } throw e; } finally { c.release(err); }
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return fail('EMAIL_TAKEN');
      this.log.error('auth.register.failed', errFields(e)); return internal('register', e);
    }
  }

  async login(emailIn: string, password: string): Promise<AuthResult<Session>> {
    const email = normalizeEmail(emailIn);
    if (!email || email.length > 254 || typeof password !== 'string' || password.length < 1 || password.length > 128) return fail('INVALID_CREDENTIALS');
    try {
      const { rows } = await this.pool.query(`SELECT u.id, u.account_status, c.password_hash FROM users u JOIN user_credentials c ON c.user_id = u.id WHERE u.email = $1`, [email]);
      const row = rows[0];
      this.dummy ??= hashPassword('dummy-password-for-timing');
      const good = await verifyPassword(password, row ? String(row.password_hash) : await this.dummy);
      if (!row || !good || String(row.account_status) !== 'active') { this.log.info('auth.login.rejected', {}); return fail('INVALID_CREDENTIALS'); }
      const token = randomBytes(32).toString('base64url'); const now = this.clock(); const expiresAt = new Date(now.getTime() + this.ttl);
      await this.pool.query(`INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1,$2,now() + ($3::double precision * interval '1 millisecond'))`, [String(row.id), sha(token), this.ttl]);
      this.log.info('auth.login', { userId: String(row.id) });
      return { ok: true, value: { token, userId: String(row.id), expiresAt } };
    } catch (e) { this.log.error('auth.login.failed', errFields(e)); return internal('login', e); }
  }

  /** A new session for an account whose owner has just been proven (provider, email code or passkey). Callers check the account is active. */
  async issueSession(userId: string): Promise<Session> {
    const token = randomBytes(32).toString('base64url'); const expiresAt = new Date(this.clock().getTime() + this.ttl);
    await this.pool.query(`INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES ($1,$2,now() + ($3::double precision * interval '1 millisecond'))`, [userId, sha(token), this.ttl]);
    return { token, userId, expiresAt };
  }

  /**
   * Sign in with a Supabase (Google) access token. Rules:
   * - the token is verified by Supabase itself; the identity must be Google-backed with a verified email;
   * - a known (provider, subject) signs in to the linked user;
   * - an unknown identity creates a NEW user only if no local account uses that email. We never auto-link to an existing
   *   email/password account (it may have been pre-registered by someone else, since this app has no email verification): EMAIL_TAKEN.
   */
  /** Is this fresh Google sign-in the very Google account that belongs to this person? Creates nothing and signs nobody in. null = Google could not be asked. */
  async confirmGoogle(userId: string, accessToken: string): Promise<boolean | null> {
    if (!this.oauth || accessToken.length < 20 || accessToken.length > 8192) return false;
    let id: ExternalIdentity | null;
    try { id = await this.oauth(accessToken); } catch (e) { this.log.error('auth.oauth.verify_failed', errFields(e)); return null; }
    if (!id || !id.viaGoogle || !id.emailVerified || !id.subject) return false;
    const { rows } = await this.pool.query(`SELECT 1 FROM oauth_identities o JOIN users u ON u.id = o.user_id WHERE o.provider = 'supabase' AND o.subject = $1 AND o.user_id = $2 AND u.account_status = 'active'`, [id.subject, userId]);
    return rows.length === 1;
  }

  async loginWithOAuth(accessToken: string): Promise<AuthResult<Session>> {
    if (!this.oauth) return fail('OAUTH_DISABLED');
    if (typeof accessToken !== 'string' || accessToken.length < 20 || accessToken.length > 8192) return fail('INVALID_CREDENTIALS');
    let id: ExternalIdentity | null;
    try { id = await this.oauth(accessToken); } catch (e) { this.log.error('auth.oauth.verify_failed', errFields(e)); return internal('verify', e); }
    const email = id ? normalizeEmail(id.email) : '';
    if (!id || !id.viaGoogle || !id.emailVerified || !id.subject || id.subject.length > 128 || !EMAIL.test(email) || email.length > 254) { this.log.info('auth.oauth.rejected', {}); return fail('INVALID_CREDENTIALS'); }
    const name = (id.displayName ?? '').trim().slice(0, 100) || email.split('@')[0]!.slice(0, 100);
    try {
      const c = await this.pool.connect(); let err: unknown;
      try {
        await c.query('BEGIN');
        const known = await c.query(`SELECT u.id, u.account_status FROM oauth_identities o JOIN users u ON u.id = o.user_id WHERE o.provider = 'supabase' AND o.subject = $1`, [id.subject]);
        let userId: string;
        if (known.rows[0]) {
          if (String(known.rows[0].account_status) !== 'active') { await c.query('ROLLBACK'); this.log.info('auth.oauth.rejected', {}); return fail('INVALID_CREDENTIALS'); }
          userId = String(known.rows[0].id);
        } else {
          const u = await c.query(`INSERT INTO users (email, display_name) VALUES ($1,$2) RETURNING id`, [email, name]); // 23505 when the email is already used
          userId = String(u.rows[0]!.id);
          await c.query(`INSERT INTO oauth_identities (provider, subject, user_id) VALUES ('supabase', $1, $2)`, [id.subject, userId]);
          await c.query(`INSERT INTO notification_outbox (event_type, recipient_user_id, payload) VALUES ('welcome', $1, '{}'::jsonb) ON CONFLICT DO NOTHING`, [userId]);
        }
        await c.query('COMMIT');
        const recorded = this.recordProviderEmail(userId, email); // runs while the session is made; never blocks sign-in
        // Only the address Google just vouched for, and only on the account that carries it.
        if (this.admins.includes(email)) {
          try { await grantListedAdmins(this.pool, [email], userId); } catch (e2) { this.log.error('auth.admin_grant.failed', errFields(e2)); }
        }
        const session = await this.issueSession(userId); await recorded;
        this.log.info('auth.oauth.login', { userId });
        return { ok: true, value: session };
      } catch (e) { err = e; try { await c.query('ROLLBACK'); } catch { /* discarded below */ } throw e; } finally { c.release(err); }
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return fail('EMAIL_TAKEN');
      this.log.error('auth.oauth.failed', errFields(e)); return internal('db', e);
    }
  }

  /** The provider vouched for this mailbox. Recorded as contact verification only when it is the account's own address. Never blocks sign-in. */
  private async recordProviderEmail(userId: string, email: string): Promise<void> {
    try {
      await this.pool.query(
        `WITH ins AS (
           INSERT INTO contact_verifications (user_id, channel, value_hash, method) SELECT id, 'email', $3, 'oauth_provider' FROM users WHERE id = $1 AND email = $2
           ON CONFLICT (user_id, channel) DO NOTHING RETURNING user_id)
         INSERT INTO verification_events (user_id, dimension, event, to_status, actor_id) SELECT user_id, 'contact', 'provider_verified', 'verified', user_id FROM ins`, [userId, email, sha(email)]);
    } catch (e) { this.log.error('auth.contact_record.failed', errFields(e)); }
  }

  /** user id for a live session of an ACTIVE account, else null (invalid/expired/revoked). A database failure is NOT "not authenticated":
   *  it is retried once, then thrown so the caller answers 503 and the client keeps its session instead of signing the user out. */
  async authenticate(token: string): Promise<string | null> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    for (let attempt = 0; ; attempt++) {
      try {
        const { rows } = await this.pool.query(`SELECT s.user_id FROM auth_sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2::timestamptz AND u.account_status = 'active'`, [sha(token), this.clock()]);
        return rows[0] ? String(rows[0].user_id) : null;
      } catch (e) {
        this.log.error('auth.authenticate.failed', errFields(e));
        if (attempt >= 1) throw new Error('auth_unavailable');
      }
    }
  }

  /** Revokes ONE session. A database failure is never swallowed: it is retried once, then thrown as `auth_unavailable` so the route answers
   *  503 (retryable), keeps the cookie and the client keeps its session. Revoking a session that is already revoked, expired or unknown is a success. */
  async logout(token: string, push?: PushIds): Promise<void> {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return;
    const dev = push?.deviceToken, web = push?.webEndpoint;
    for (let attempt = 0; ; attempt++) {
      try {
        if (!dev && !web) { await this.pool.query(`UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [sha(token)]); return; }
        await this.revokeWithPush(token, dev, web); return;
      } catch (e) { this.log.error('auth.logout.failed', errFields(e)); if (attempt >= 1) throw new Error('auth_unavailable'); }
    }
  }
  /** One transaction: this session's own device token and web-push endpoint are removed (only rows of the session's own user) and the session is revoked, or nothing changes.
   *  Safe to repeat: after an ambiguous COMMIT the session row is still found (revoked), the deletes find nothing and the update is a no-op. */
  private async revokeWithPush(token: string, dev: string | undefined, web: string | undefined): Promise<void> {
    const c = await this.pool.connect(); let err: unknown;
    try {
      await c.query('BEGIN');
      const who = await c.query(`SELECT user_id FROM auth_sessions WHERE token_hash = $1 FOR UPDATE`, [sha(token)]);
      const uid = who.rows[0]?.user_id as string | undefined;
      if (uid) {
        if (dev) await c.query(`DELETE FROM device_tokens WHERE user_id = $1 AND token = $2`, [uid, dev]);
        if (web) await c.query(`DELETE FROM web_push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [uid, web]);
        await c.query(`UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [sha(token)]);
      }
      await c.query('COMMIT');
    } catch (e) { err = e; try { await c.query('ROLLBACK'); } catch { /* the connection is discarded below */ } throw e; } finally { c.release(err); }
  }
  /** Signing out everywhere also removes every device token and web-push registration of THIS person (all their devices are signed out), in the same transaction as the revocation. */
  private async revokeAllWithPush(userId: string): Promise<{ rows: Array<{ id?: unknown; revoked_at?: Date | null }> }> {
    const c = await this.pool.connect(); let err: unknown;
    try {
      await c.query('BEGIN');
      await c.query(`DELETE FROM device_tokens WHERE user_id = $1`, [userId]);
      await c.query(`DELETE FROM web_push_subscriptions WHERE user_id = $1`, [userId]);
      const done = await c.query(`UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id, revoked_at`, [userId]);
      await c.query('COMMIT');
      return done;
    } catch (e) { err = e; try { await c.query('ROLLBACK'); } catch { /* discarded below */ } throw e; } finally { c.release(err); }
  }
  /** Revokes EVERY live session of the person and returns how many it revoked. It never reports success unless a second query confirms that no session
   *  that existed when the revocation ran is still live (a partial or interrupted revocation throws `auth_unavailable`; it is safe to repeat). */
  async logoutAll(userId: string): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      try {
        const done = await this.revokeAllWithPush(userId);
        const revoked = done.rows.length;
        const at = done.rows[0]?.revoked_at ?? null; // the statement's own timestamp: a session created after it is a new sign-in, not a leftover
        const left = await this.pool.query(`SELECT count(*)::int AS n FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz)`, [userId, at]);
        const n = Number(left.rows[0]?.n);
        if (!Number.isFinite(n)) throw new Error('logout_all_unverified');
        if (n > 0) throw new Error('logout_all_incomplete');
        return revoked;
      } catch (e) { this.log.error('auth.logoutAll.failed', errFields(e)); if (attempt >= 1) throw new Error('auth_unavailable'); }
    }
  }
}
