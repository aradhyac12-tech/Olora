// Shared harness for the Slice 5.3 integration tests: the REAL Fastify app, REAL AuthService (register/login/session) and REAL PostgreSQL.
// The only fake is the outbound mailer, which captures messages instead of delivering them.
import assert from 'node:assert/strict';
import { buildApp } from '../../src/server/app.ts';
import { AuthService, type IdentityVerifier } from '../../src/auth/service.ts';
import { IntroductionService } from '../../src/introductions/service.ts';
import { SearchService, pgSearchDeps } from '../../src/search/service.ts';
import { UsernameService } from '../../src/social/username.ts';
import { StrengthService } from '../../src/strength/service.ts';
import { TreeService } from '../../src/strength/tree.ts';
import { InstagramService } from '../../src/social/instagram.ts';
import { ConnectionService } from '../../src/social/connections.ts';
import { ProfileService } from '../../src/social/profile.ts';
import { SafetyService } from '../../src/social/safety.ts';
import { BridgeService } from '../../src/bridge/service.ts';
import { AccountService } from '../../src/social/account.ts';
import { PgRateLimiter } from '../../src/social/pgRateLimit.ts';
import type { LimiterPort } from '../../src/social/rateLimit.ts';
import { parseMatchKeys, type MatchKeys } from '../../src/discovery/matchTokens.ts';
import { buildTrust } from '../../src/trust/wire.ts';
import { noMailer, type Mailer, type MailMessage } from '../../src/trust/mailer.ts';
import { noTelegram, type TelegramApi } from '../../src/trust/telegram.ts';
import type { Texter } from '../../src/trust/texter.ts';
import type { TrustConfig } from '../../src/trust/config.ts';
import type { SocialPool } from '../../src/social/db.ts';
import { PolicyService, POLICY_VERSION } from '../../src/account/policy.ts';
import { InboxService } from '../../src/account/inbox.ts';
import { AccountSecurityService } from '../../src/auth/security.ts';
import { PasskeyService, type PasskeyConfig } from '../../src/auth/passkeys.ts';



export const DB = process.env.DATABASE_URL;
export const skip = DB ? false : 'DATABASE_URL not set — PostgreSQL Slice 5.3 tests NOT RUN';
export type Pool = SocialPool & { end(): Promise<void> };
let pool: Pool | null = null;
export async function db(): Promise<Pool> {
  if (pool) return pool;
  const name: string = 'pg'; const pg = await import(name);
  pool = new pg.default.Pool({ connectionString: DB, max: 12 }) as Pool;
  (pool as unknown as { on(e: string, f: (x: unknown) => void): void }).on('error', () => { /* a backend killed on purpose by a failure-injection test must not crash the run */ });
  return pool;
}
export const q = async (sql: string, p: unknown[] = []) => (await (await db()).query(sql, p)).rows;
export const num = async (sql: string, p: unknown[] = []) => Number((await q(sql, p))[0]!.n);
export async function closeDb() { await pool?.end(); pool = null; }

export interface Member { id: string; token: string; email: string; name: string; username: string }
export interface Reply { status: number; json: any; text: string; headers: Record<string, unknown> }
export interface WorldOptions {
  /** Looks at pictures (photo and document checks). Default: none, so those checks are not offered. */ vision?: import('../../src/vision/client.ts').Vision;
  /** Identity verification providers (idv/config.ts). Default: none configured. */ idv?: import('../../src/trust/idv/config.ts').IdvConfig; idvHttp?: import('../../src/trust/idv/didit.ts').Http;
  /** Run every service on this pool (a restricted, non-owner login) instead of the owner pool. Setup and assertions still use the owner. */ appPool?: unknown;
  /** University evidence encryption key: undefined = a fixed test key, null = evidence upload off. */ evidenceKey?: Buffer | null; /** A versioned keyring (the current key is the highest version). */ evidenceKeyring?: import('../../src/trust/sealed.ts').Keyring;
  /** Fastify logger options (Gate 4-6: tests capture the real log stream). */ logger?: any;
  /** Members are findable by name from the start (default false = the real privacy default: opt-in). */ findable?: boolean;
  /** Matching keys; undefined = the development key, null = none (matching off). */ contactKeys?: MatchKeys | null; /** Enforce terms acceptance; members accept unless created with agree: false. */ policy?: boolean; mail?: boolean; text?: boolean; tg?: boolean; manualReview?: boolean; requireVerifiedContact?: boolean; oauth?: IdentityVerifier; limits?: Record<string, number>; sharedLimiter?: LimiterPort; adminEmails?: string[];
  /** false = no email/number/password steps after sign-in (screen walkthroughs). */ accountSetup?: boolean;
  /** Register the email-code, password and passkey routes. */ security?: { passwordSignup?: boolean; passkeys?: PasskeyConfig | null } }

export async function world(o: WorldOptions = {}) {
  const owner = await db(); const p = (o.appPool as Pool | undefined) ?? owner; // appPool: run the whole API as a non-owner login (see university.approle)
  await owner.query('TRUNCATE users, institutions, communities, trust_audit_events, moderation_actions, metric_daily, rate_limit_buckets, banned_identifiers CASCADE');
  await owner.query('SELECT wcim_seed_oshsu()');
  const outbox: MailMessage[] = [];
  let mailDown = false;
  const capture: Mailer = { name: 'capture', configured: true, send: async (m) => { if (mailDown) throw new Error('down'); outbox.push(m); } };
  const texts: Array<{ to: string; code: string }> = [];
  const texter: Texter = { name: 'capture', configured: o.text !== false, send: async (to, code) => { texts.push({ to, code }); } };
  const telegram: TelegramApi = o.tg ? { configured: true, botUsername: 'olora_test_bot', secret: 'test_secret_0123456789' } : noTelegram;
  const cfg: TrustConfig = { vision: o.vision, idv: o.idv, idvHttp: o.idvHttp, mailer: o.mail === false ? noMailer : capture, texter, telegram, identityManualReview: o.manualReview ?? true, requireVerifiedContact: o.requireVerifiedContact ?? false, requireAccountSetup: o.accountSetup ?? true, evidenceKey: o.evidenceKeyring ? o.evidenceKeyring.get(o.evidenceKeyring.current) : o.evidenceKey === undefined ? Buffer.alloc(32, 7) : o.evidenceKey, evidenceKeyring: o.evidenceKeyring ?? null, contactKeys: o.contactKeys === undefined ? parseMatchKeys(undefined, false).keys : o.contactKeys };
  const intro = new IntroductionService(p), search = new SearchService(pgSearchDeps(p)), connections = new ConnectionService(p), safety = new SafetyService(p);
  const auth = new AuthService(p, { oauthVerifier: o.oauth, adminEmails: o.adminEmails });
  const limiter = new PgRateLimiter(p);
  // High ceilings so journeys are not throttled; the rate-limit tests lower them explicitly.
  const limits = { mutateUser: 10_000, lookupUser: 10_000, lookupIp: 10_000, lookupFailUser: 10_000, lookupFailIp: 10_000, requestUser: 10_000, instagramStart: 10_000, safetyUser: 10_000, ...o.limits };
  const trust = buildTrust(p, cfg, { connections, safety, intro, search });
  const accountSecurity = new AccountSecurityService(p, cfg.mailer, auth, { passwordSignup: o.security?.passwordSignup });
  const security = o.security ? { security: accountSecurity, passkeys: new PasskeyService(accountSecurity, auth, o.security.passkeys ?? null) } : undefined;
  const strengthSvc = new StrengthService(p);
  const app = buildApp({ security, service: intro, auth, search, social: { policy: o.policy ? new PolicyService(p) : undefined, inbox: new InboxService(p), strength: strengthSvc, tree: new TreeService(p, strengthSvc), usernames: new UsernameService(p), instagram: new InstagramService(p, { provider: null }), connections,
    profile: new ProfileService(p), safety, account: new AccountService(p), bridge: new BridgeService(p), intro, search, limits, trust, limiter },
    authRateLimit: { max: 10_000, timeWindow: '1 minute' }, searchRateLimit: { max: 10_000, timeWindow: '1 minute' }, sharedLimiter: o.sharedLimiter, logger: o.logger });
  await app.ready();
  let n = 0;
  const idem = () => `t53-${process.pid}-${++n}-${Math.random().toString(36).slice(2, 10)}`;
  /** `as` null = anonymous. Rate-limit buckets are keyed per IP, so tests can vary it. */
  const call = async (as: Member | null, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const r = await app.inject({ method: method as 'GET', url, payload: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(as ? { authorization: `Bearer ${as.token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'idempotency-key': idem(), ...headers } });
    return { status: r.statusCode, text: r.body, json: r.body && r.headers['content-type']?.toString().includes('json') ? r.json() : null, headers: r.headers };
  };
  /** Call and require a status; returns the parsed body. */
  const expect = async (status: number, as: Member | null, method: string, url: string, body?: unknown, headers?: Record<string, string>) => {
    const r = await call(as, method, url, body, headers);
    assert.equal(r.status, status, `${method} ${url} -> ${r.status} ${r.text}`);
    return r.json;
  };
  const refused = async (status: number, code: string, as: Member | null, method: string, url: string, body?: unknown, headers?: Record<string, string>) => {
    const j = await expect(status, as, method, url, body, headers); assert.equal(j.error.code, code, `${method} ${url}`);
  };
  let people = 0;
  const member = async (name: string, m: { discoverable?: boolean; findable?: boolean; accepts?: boolean; email?: string; agree?: boolean } = {}): Promise<Member> => {
    const username = `${name.toLowerCase().replace(/[^a-z0-9]/g, '')}_${++people}`;
    const email = m.email ?? `${username}@people.test`, password = 'correct horse battery';
    const reg = await expect(201, null, 'POST', '/v1/auth/register', { email, password, displayName: name });
    const session = await expect(200, null, 'POST', '/v1/auth/login', { email, password });
    const me: Member = { id: reg.userId, token: session.token, email, name, username };
    if (o.policy && m.agree !== false) await expect(200, me, 'POST', '/v1/policy', { version: POLICY_VERSION, adult: true, terms: true });
    await q(`UPDATE users SET username = $2, discoverable = $3, accepts_introductions = $4, findable_by_name = $5 WHERE id = $1`, [me.id, username, m.discoverable ?? true, m.accepts ?? true, m.findable ?? (o.findable ?? true)]);
    return me;
  };
  const staff = async (name: string, ...roles: string[]) => { const m = await member(name, { discoverable: false }); for (const r of roles) await q(`INSERT INTO staff_roles (user_id, role) VALUES ($1,$2)`, [m.id, r]); return m; };
  /** The full mutual-confirmation flow. Returns the relationship id. */
  const connect = async (a: Member, b: Member): Promise<string> => {
    const was = (await q(`SELECT discoverable FROM users WHERE id=$1`, [b.id]))[0]!.discoverable;
    await q(`UPDATE users SET discoverable = true WHERE id = $1`, [b.id]);
    const r = await expect(201, a, 'POST', '/v1/connections/request', { username: b.username, relationshipType: 'colleague' });
    await expect(200, b, 'POST', `/v1/connections/${r.connection.id}/confirm`);
    await q(`UPDATE users SET discoverable = $2 WHERE id = $1`, [b.id, was]);
    return r.connection.id;
  };
  const lastCode = (to: string) => { const m = [...outbox].reverse().find((x) => x.to === to); assert.ok(m, `no mail to ${to}`); return /\b(\d{6})\b/.exec(m.text)![1]!; };
  const verifyContact = async (m: Member) => { await expect(201, m, 'POST', '/v1/contact/code', {}); await expect(200, m, 'POST', '/v1/contact/verify', { code: lastCode(m.email) }); };
  return { accountSecurity, p, app, call, expect, refused, member, staff, connect, outbox, texts, lastCode, verifyContact, auth, trust, intro, idem, limiter, failMail: (v: boolean) => { mailDown = v; } };
}
export type World = Awaited<ReturnType<typeof world>>;
