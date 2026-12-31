// Passkeys (WebAuthn). The checking of signatures, origins and challenges is done by @simplewebauthn/server; this file keeps the state.
// - Adding one needs fresh proof: the password, or (for accounts without one) a sign-in in the last 24 hours or Google confirming the same account again, without signing out (the device also asks for your fingerprint or screen lock).
// - Signing in needs no username: the device offers the passkey. User verification (fingerprint, face or screen lock) is required.
// - Every challenge is single use and lasts five minutes.
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, AuthenticatorTransport, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { errFields, noopLogger, type Logger } from '../introductions/logger.ts';
import { asStr, isUuid, withTx, type SocialPool } from '../social/db.ts';
import { verifyPassword } from './password.ts';
import { newTicket, sha, TICKET, type AccountSecurityService, type SessionIssuer } from './security.ts';
import type { Session } from './service.ts';

export const PASSKEY = { perAccount: 10, challengeMin: 5, freshSignInMin: 1440 } as const;
export interface PasskeyConfig { rpId: string; origins: string[] }
export type PasskeyCode = 'INVALID_INPUT' | 'INVALID_CREDENTIALS' | 'REAUTH_REQUIRED' | 'PASSKEY_FAILED' | 'PASSKEYS_OFF' | 'QUOTA_EXCEEDED' | 'ALREADY_EXISTS' | 'NOT_FOUND' | 'INTERNAL';
export type Pk<T> = { ok: true; value: T } | { ok: false; code: PasskeyCode };
const fail = <T>(code: PasskeyCode): Pk<T> => ({ ok: false, code });
const done = <T>(value: T): Pk<T> => ({ ok: true, value });
export interface PasskeyItem { id: string; name: string; createdAt: string; lastUsedAt: string | null; synced: boolean }
export interface SignInMethods { password: boolean; google: boolean; passkeys: PasskeyItem[]; passkeysAvailable: boolean }
const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string).toISOString());
const TRANSPORTS = new Set(['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb']);

export class PasskeyService {
  private readonly pool: SocialPool; private readonly sessions: SessionIssuer; private readonly security: AccountSecurityService; private readonly log: Logger;
  readonly config: PasskeyConfig | null;
  constructor(security: AccountSecurityService, sessions: SessionIssuer, config: PasskeyConfig | null, o: { logger?: Logger } = {}) {
    this.pool = security.pool; this.security = security; this.sessions = sessions; this.config = config; this.log = o.logger ?? noopLogger;
  }
  private async guard<T>(name: string, fn: () => Promise<Pk<T>>): Promise<Pk<T>> {
    try { return await fn(); } catch (e) { this.log.error(`passkey.${name}.failed`, errFields(e)); return fail('INTERNAL'); }
  }

  methods(userId: string): Promise<Pk<SignInMethods>> {
    return this.guard<SignInMethods>('methods', async () => {
      const m = await this.pool.query(`SELECT EXISTS (SELECT 1 FROM user_credentials WHERE user_id = $1) AS password, EXISTS (SELECT 1 FROM oauth_identities WHERE user_id = $1) AS google`, [userId]);
      const k = await this.pool.query(`SELECT id, name, created_at, last_used_at, backed_up FROM passkeys WHERE user_id = $1 ORDER BY created_at, id`, [userId]);
      return done({ password: m.rows[0]!.password === true, google: m.rows[0]!.google === true, passkeysAvailable: this.config !== null,
        passkeys: k.rows.map((r) => ({ id: asStr(r.id), name: asStr(r.name), createdAt: iso(r.created_at)!, lastUsedAt: iso(r.last_used_at), synced: r.backed_up === true })) });
    });
  }

  private async remember(purpose: 'register' | 'login', userId: string | null, challenge: string): Promise<string> {
    const ticket = newTicket();
    await this.pool.query(`DELETE FROM webauthn_challenges WHERE expires_at < now()`);
    await this.pool.query(`INSERT INTO webauthn_challenges (ticket_hash, purpose, user_id, challenge, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5::int))`,
      [sha(ticket), purpose, userId, challenge, PASSKEY.challengeMin]);
    return ticket;
  }
  /** Removes the challenge as it reads it, so a response can be checked once. */
  private async take(purpose: 'register' | 'login', userId: string | null, ticket: string): Promise<string | null> {
    if (!TICKET.test(ticket)) return null;
    const { rows } = await this.pool.query(`DELETE FROM webauthn_challenges WHERE ticket_hash = $1 AND purpose = $2 AND user_id IS NOT DISTINCT FROM $3::uuid AND expires_at > now() RETURNING challenge`, [sha(ticket), purpose, userId]);
    return rows[0] ? asStr(rows[0].challenge) : null;
  }

  addOptions(userId: string, token: string, password: string | undefined, googleToken?: string): Promise<Pk<{ ticket: string; options: PublicKeyCredentialCreationOptionsJSON }>> {
    return this.guard<{ ticket: string; options: PublicKeyCredentialCreationOptionsJSON }>('add_options', async () => {
      const cfg = this.config; if (!cfg) return fail('PASSKEYS_OFF');
      const u = await this.pool.query(`SELECT u.email, u.display_name, c.password_hash,
          EXISTS (SELECT 1 FROM auth_sessions s WHERE s.user_id = u.id AND s.token_hash = $2 AND s.created_at > now() - make_interval(mins => $3::int)) AS fresh
        FROM users u LEFT JOIN user_credentials c ON c.user_id = u.id WHERE u.id = $1`, [userId, sha(token), PASSKEY.freshSignInMin]);
      const r = u.rows[0]; if (!r) return fail('NOT_FOUND');
      if (googleToken !== undefined) {
        const same = this.sessions.confirmGoogle ? await this.sessions.confirmGoogle(userId, googleToken) : false;
        if (same === null) return fail('INTERNAL');
        if (!same) return fail('INVALID_CREDENTIALS');
      } else if (r.password_hash !== null) {
        if (!password) return fail('REAUTH_REQUIRED');
        if (!(await verifyPassword(password, asStr(r.password_hash)))) return fail('INVALID_CREDENTIALS');
      } else if (r.fresh !== true) return fail('REAUTH_REQUIRED');
      const have = (await this.pool.query(`SELECT credential_id, transports FROM passkeys WHERE user_id = $1`, [userId])).rows;
      if (have.length >= PASSKEY.perAccount) return fail('QUOTA_EXCEEDED');
      const options = await generateRegistrationOptions({
        rpName: 'Olora', rpID: cfg.rpId, userName: asStr(r.email), userDisplayName: asStr(r.display_name), userID: new TextEncoder().encode(userId), attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: have.map((x) => ({ id: asStr(x.credential_id), transports: x.transports as AuthenticatorTransport[] })),
      });
      return done({ ticket: await this.remember('register', userId, options.challenge), options });
    });
  }

  add(userId: string, ticket: string, response: unknown, name: string): Promise<Pk<{ added: true }>> {
    return this.guard<{ added: true }>('add', async () => {
      const cfg = this.config; if (!cfg) return fail('PASSKEYS_OFF');
      const challenge = await this.take('register', userId, ticket); if (!challenge) return fail('PASSKEY_FAILED');
      let v;
      try { v = await verifyRegistrationResponse({ response: response as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: cfg.origins, expectedRPID: cfg.rpId, requireUserVerification: true }); }
      catch (e) { this.log.info('passkey.add.rejected', errFields(e)); return fail('PASSKEY_FAILED'); }
      if (!v.verified) return fail('PASSKEY_FAILED');
      const { credential, credentialBackedUp } = v.registrationInfo;
      const transports = (Array.isArray(credential.transports) ? credential.transports : []).filter((t) => TRANSPORTS.has(t));
      const label = name.trim().slice(0, 60) || 'Passkey';
      const out = await withTx<Pk<{ email: string }>>(this.pool, async (c) => {
        const u = await c.query(`SELECT email FROM users WHERE id = $1 AND account_status = 'active' FOR UPDATE`, [userId]);
        if (!u.rows[0]) return fail('NOT_FOUND');
        const n = await c.query(`SELECT count(*)::int AS n FROM passkeys WHERE user_id = $1`, [userId]);
        if (Number(n.rows[0]!.n) >= PASSKEY.perAccount) return fail('QUOTA_EXCEEDED');
        const ins = await c.query(`INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, name, backed_up) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (credential_id) DO NOTHING RETURNING id`,
          [userId, credential.id, Buffer.from(credential.publicKey), credential.counter, transports, label, credentialBackedUp]);
        return ins.rows[0] ? done({ email: asStr(u.rows[0].email) }) : fail('ALREADY_EXISTS');
      });
      if (!out.ok) return out;
      this.security.notify({ to: out.value.email, subject: 'A passkey was added to your Olora account', text: 'A passkey that can sign in to your Olora account was just added.\n\nIf this was not you, choose "Forgot password?" on the sign-in screen, or remove it under Profile > Sign-in and security.' });
      return done({ added: true });
    });
  }

  remove(userId: string, id: string): Promise<Pk<{ removed: true }>> {
    return this.guard<{ removed: true }>('remove', async () => {
      if (!isUuid(id)) return fail('NOT_FOUND');
      const r = await this.pool.query(`DELETE FROM passkeys WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId]);
      return r.rows[0] ? done({ removed: true }) : fail('NOT_FOUND');
    });
  }

  signInOptions(): Promise<Pk<{ ticket: string; options: PublicKeyCredentialRequestOptionsJSON }>> {
    return this.guard<{ ticket: string; options: PublicKeyCredentialRequestOptionsJSON }>('login_options', async () => {
      const cfg = this.config; if (!cfg) return fail('PASSKEYS_OFF');
      const options = await generateAuthenticationOptions({ rpID: cfg.rpId, userVerification: 'required', allowCredentials: [] });
      return done({ ticket: await this.remember('login', null, options.challenge), options });
    });
  }

  signIn(ticket: string, response: unknown): Promise<Pk<Session>> {
    return this.guard<Session>('login', async () => {
      const cfg = this.config; if (!cfg) return fail('PASSKEYS_OFF');
      const challenge = await this.take('login', null, ticket); if (!challenge) return fail('PASSKEY_FAILED');
      const res = response as Partial<AuthenticationResponseJSON> | null;
      if (!res || typeof res.id !== 'string' || res.id.length > 1400) return fail('PASSKEY_FAILED');
      const { rows } = await this.pool.query(`SELECT p.id, p.user_id, p.public_key, p.counter, u.account_status FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.credential_id = $1`, [res.id]);
      const r = rows[0];
      if (!r || asStr(r.account_status) !== 'active') return fail('PASSKEY_FAILED');
      const handle = res.response?.userHandle;
      if (handle && Buffer.from(handle, 'base64url').toString('utf8') !== asStr(r.user_id)) return fail('PASSKEY_FAILED');
      let v;
      try {
        v = await verifyAuthenticationResponse({ response: res as AuthenticationResponseJSON, expectedChallenge: challenge, expectedOrigin: cfg.origins, expectedRPID: cfg.rpId, requireUserVerification: true,
          credential: { id: res.id, publicKey: new Uint8Array(r.public_key as Buffer), counter: Number(r.counter) } });
      } catch (e) { this.log.info('passkey.login.rejected', errFields(e)); return fail('PASSKEY_FAILED'); }
      if (!v.verified) return fail('PASSKEY_FAILED');
      await this.pool.query(`UPDATE passkeys SET counter = $2, backed_up = $3, last_used_at = now() WHERE id = $1`, [r.id, v.authenticationInfo.newCounter, v.authenticationInfo.credentialBackedUp]);
      this.log.info('passkey.login', { userId: asStr(r.user_id) });
      return done(await this.sessions.issueSession(asStr(r.user_id)));
    });
  }
}
