// Verified Instagram identity, via Instagram's own OAuth ("Instagram API with Instagram Login").
// Why this is genuine: the user signs in to Instagram itself and approves; Olora's SERVER then exchanges the one-time code with its app secret and
// asks Instagram "who is this?". The handle and the immutable Instagram account id come from Instagram's response, never from anything the user typed.
// Hardening: single-use short-lived `state` bound to the signed-in Olora user (only its SHA-256 is stored), the callback endpoint trusts nothing but that
// state, the access token is discarded immediately (never stored or logged), one Instagram account can be verified by ONE Olora user, and the
// redirect target is built only from server config (no open redirect).
// Meta limitation: Instagram Login works for Professional (Business/Creator) accounts only. Personal accounts cannot be verified by any official API.
import { createHash, randomBytes } from 'node:crypto';
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { audit, asStr, fail, isUuid, ok, sqlState, withTx, type Out, type SocialPool } from './db.ts';

export interface InstagramConfig { appId: string; appSecret: string; redirectUri: string; webReturnUrl: string | null; appScheme: string }
export interface InstagramAccount { id: string; username: string }
/** What the service needs from Instagram. Tests pass a fake; production uses metaProvider(). */
export interface InstagramProvider {
  authorizeUrl(state: string): string;
  /** Exchange the one-time code and read the account. Throws on any failure. */
  fetchAccount(code: string): Promise<InstagramAccount>;
}
export type CompleteStatus = 'verified' | 'denied' | 'expired' | 'taken' | 'failed';
export interface CompleteResult { status: CompleteStatus; client: 'web' | 'app' }

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const STATE_RE = /^[A-Za-z0-9_-]{43}$/;
const STATE_TTL_MIN = 10, MAX_LIVE_STATES = 5;

export function metaProvider(cfg: InstagramConfig, fetchImpl: typeof fetch = fetch): InstagramProvider {
  return {
    authorizeUrl(state) {
      const u = new URL('https://www.instagram.com/oauth/authorize');
      u.searchParams.set('client_id', cfg.appId); u.searchParams.set('redirect_uri', cfg.redirectUri); u.searchParams.set('response_type', 'code');
      u.searchParams.set('scope', 'instagram_business_basic'); u.searchParams.set('state', state);
      return u.toString();
    },
    async fetchAccount(code) {
      const body = new URLSearchParams({ client_id: cfg.appId, client_secret: cfg.appSecret, grant_type: 'authorization_code', redirect_uri: cfg.redirectUri, code });
      const tr = await fetchImpl('https://api.instagram.com/oauth/access_token', { method: 'POST', body, signal: AbortSignal.timeout(10_000) });
      if (!tr.ok) throw new Error(`instagram_token_${tr.status}`);
      const tj = (await tr.json()) as { access_token?: unknown; data?: Array<{ access_token?: unknown }> };
      const token = typeof tj.access_token === 'string' ? tj.access_token : typeof tj.data?.[0]?.access_token === 'string' ? tj.data[0].access_token : '';
      if (!token) throw new Error('instagram_no_token');
      const me = new URL('https://graph.instagram.com/v21.0/me');
      me.searchParams.set('fields', 'user_id,username'); me.searchParams.set('access_token', token);
      const pr = await fetchImpl(me, { signal: AbortSignal.timeout(10_000) });
      if (!pr.ok) throw new Error(`instagram_profile_${pr.status}`);
      const pj = (await pr.json()) as { user_id?: unknown; id?: unknown; username?: unknown };
      const id = String(pj.user_id ?? pj.id ?? ''), username = typeof pj.username === 'string' ? pj.username.trim().toLowerCase() : '';
      if (!/^\d{1,32}$/.test(id) || !/^[a-z0-9._]{1,30}$/.test(username)) throw new Error('instagram_bad_profile');
      return { id, username }; // the access token goes out of scope here: it is never stored
    },
  };
}

/** Meta "Instagram API with Unified Login" (new Meta apps): Facebook Login for Business with a configuration (config_id); Meta App ID/secret.
 *  Same guarantees as metaProvider: the server exchanges the one-time code, then asks Meta which Instagram account the user shared.
 *  The token is used for two read calls and then dropped (never stored or logged). */
export interface UnifiedConfig { appId: string; appSecret: string; redirectUri: string; configId: string }
const GRAPH = 'https://graph.facebook.com/v26.0';
export function unifiedProvider(cfg: UnifiedConfig, fetchImpl: typeof fetch = fetch): InstagramProvider {
  return {
    authorizeUrl(state) {
      const u = new URL('https://www.facebook.com/dialog/oauth');
      u.searchParams.set('client_id', cfg.appId); u.searchParams.set('config_id', cfg.configId); u.searchParams.set('redirect_uri', cfg.redirectUri);
      u.searchParams.set('response_type', 'code'); u.searchParams.set('override_default_response_type', 'true'); u.searchParams.set('state', state);
      u.searchParams.set('display', 'popup'); u.searchParams.set('prompt', 'login');
      return u.toString();
    },
    async fetchAccount(code) {
      const t = new URL(`${GRAPH}/oauth/access_token`);
      t.searchParams.set('client_id', cfg.appId); t.searchParams.set('client_secret', cfg.appSecret); t.searchParams.set('redirect_uri', cfg.redirectUri); t.searchParams.set('code', code);
      const tr = await fetchImpl(t, { signal: AbortSignal.timeout(10_000) });
      if (!tr.ok) throw new Error(`instagram_token_${tr.status}`);
      const token = ((await tr.json()) as { access_token?: unknown }).access_token;
      if (typeof token !== 'string' || !token) throw new Error('instagram_no_token');
      const a = new URL(`${GRAPH}/me/assigned_instagram_accounts`);
      a.searchParams.set('fields', 'id,username'); a.searchParams.set('access_token', token);
      const ar = await fetchImpl(a, { signal: AbortSignal.timeout(10_000) });
      if (!ar.ok) throw new Error(`instagram_accounts_${ar.status}`);
      const list = ((await ar.json()) as { data?: Array<{ id?: unknown; username?: unknown }> }).data ?? [];
      const first = list[0];
      if (!first) throw new Error('instagram_no_account');
      const id = String(first.id ?? '');
      let username = typeof first.username === 'string' ? first.username : '';
      if (!username && /^\d{1,32}$/.test(id)) {
        const pr = await fetchImpl(`${GRAPH}/${id}?fields=username&access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(10_000) });
        if (pr.ok) { const pj = (await pr.json()) as { username?: unknown }; if (typeof pj.username === 'string') username = pj.username; }
      }
      username = username.trim().toLowerCase();
      if (!/^\d{1,32}$/.test(id) || !/^[a-z0-9._]{1,30}$/.test(username)) throw new Error('instagram_bad_profile');
      return { id, username };
    },
  };
}

export class InstagramService {
  private readonly pool: SocialPool;
  private readonly log: Logger;
  private readonly provider: InstagramProvider | null;
  private readonly cfg: Pick<InstagramConfig, 'webReturnUrl' | 'appScheme'>;
  constructor(pool: SocialPool, o: { provider?: InstagramProvider | null; webReturnUrl?: string | null; appScheme?: string; logger?: Logger } = {}) {
    this.pool = pool; this.log = o.logger ?? noopLogger; this.provider = o.provider ?? null;
    this.cfg = { webReturnUrl: o.webReturnUrl ?? null, appScheme: o.appScheme ?? 'olora' };
  }
  get enabled(): boolean { return this.provider !== null; }

  /** Begin verification for the signed-in user. Returns the Instagram sign-in URL to open. */
  async start(userId: string, client: 'web' | 'app'): Promise<Out<{ authorizeUrl: string }>> {
    if (!this.provider) return fail('INSTAGRAM_DISABLED');
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try {
      const state = randomBytes(32).toString('base64url');
      const res = await withTx<Out<null>>(this.pool, async (c) => {
        const u = await c.query(`SELECT id FROM users WHERE id=$1 AND account_status='active' FOR UPDATE`, [userId]);
        if (!u.rows[0]) return fail('NOT_FOUND');
        await c.query(`DELETE FROM instagram_oauth_states WHERE user_id=$1 AND (expires_at <= now() OR consumed_at IS NOT NULL)`, [userId]);
        await c.query(`DELETE FROM instagram_oauth_states WHERE id IN (SELECT id FROM instagram_oauth_states WHERE user_id=$1 ORDER BY created_at DESC OFFSET $2)`, [userId, MAX_LIVE_STATES - 1]);
        await c.query(`INSERT INTO instagram_oauth_states (user_id, state_hash, client, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4::int))`, [userId, sha(state), client, STATE_TTL_MIN]);
        return ok(null);
      });
      return res.ok ? ok({ authorizeUrl: this.provider.authorizeUrl(state) }) : fail(res.code);
    } catch (e) { this.log.error('instagram.start.error', errFields(e)); return fail('INTERNAL'); }
  }

  /**
   * Handle Instagram's redirect. Public endpoint: the ONLY trust anchor is the single-use state created by start().
   * Never throws; never reveals why beyond a coarse status.
   */
  async complete(input: { code?: string; state?: string; denied?: boolean }): Promise<CompleteResult> {
    const res = (status: CompleteStatus, client: 'web' | 'app' = 'web'): CompleteResult => ({ status, client });
    if (!this.provider || typeof input.state !== 'string' || !STATE_RE.test(input.state)) return res('failed');
    let st: { userId: string; client: 'web' | 'app'; expired: boolean };
    try {
      const r = await this.pool.query(
        `UPDATE instagram_oauth_states SET consumed_at = now() WHERE state_hash = $1 AND consumed_at IS NULL RETURNING user_id, client, (expires_at <= now()) AS expired`, [sha(input.state)]);
      if (!r.rows[0]) return res('failed');
      st = { userId: asStr(r.rows[0].user_id), client: asStr(r.rows[0].client) === 'app' ? 'app' : 'web', expired: r.rows[0].expired === true };
    } catch (e) { this.log.error('instagram.state.error', errFields(e)); return res('failed'); }
    if (st.expired) return res('expired', st.client);
    if (input.denied || typeof input.code !== 'string' || input.code.length < 8 || input.code.length > 2048) return res('denied', st.client);
    let acct: InstagramAccount;
    try { acct = await this.provider.fetchAccount(input.code.replace(/#_$/, '')); }
    catch (e) { this.log.warn('instagram.exchange.failed', { errName: (e as Error)?.name ?? 'unknown', reason: String((e as Error)?.message ?? '').slice(0, 40) }); return res('failed', st.client); }
    try {
      const out = await withTx<CompleteStatus>(this.pool, async (c) => {
        const u = await c.query(`SELECT id FROM users WHERE id=$1 AND account_status='active' FOR UPDATE`, [st.userId]);
        if (!u.rows[0]) return 'failed';
        const owner = await c.query(`SELECT user_id FROM external_profiles WHERE platform='instagram' AND provider_user_id=$1 AND verification_status='verified' AND user_id <> $2`, [acct.id, st.userId]);
        if (owner.rows[0]) return 'taken';
        await c.query(`DELETE FROM external_profiles WHERE user_id=$1 AND platform='instagram' AND provider_user_id IS DISTINCT FROM $2`, [st.userId, acct.id]);
        const upd = await c.query(
          `UPDATE external_profiles SET username=$3, normalized_username=lower(btrim($3)), verified_at=now() WHERE user_id=$1 AND platform='instagram' AND provider_user_id=$2 RETURNING id`, [st.userId, acct.id, acct.username]);
        if (!upd.rows[0]) {
          await c.query(
            `INSERT INTO external_profiles (user_id, platform, username, normalized_username, verification_status, provider_user_id, verified_at) VALUES ($1,'instagram',$2,lower(btrim($2)),'verified',$3,now())`,
            [st.userId, acct.username, acct.id]);
        }
        await audit(c, { type: 'instagram_verified', actorId: st.userId });
        return 'verified';
      });
      return res(out, st.client);
    } catch (e) {
      if (sqlState(e) === '23505') return res('taken', st.client);
      this.log.error('instagram.complete.error', errFields(e)); return res('failed', st.client);
    }
  }

  /** Where to send the browser after the callback. Built from server config + a fixed status word only. null = no web return URL configured. */
  returnUrl(r: CompleteResult): string | null {
    if (r.client === 'app') return `${this.cfg.appScheme}://instagram?status=${r.status}`;
    if (!this.cfg.webReturnUrl) return null;
    const u = new URL(this.cfg.webReturnUrl); u.searchParams.set('ig', r.status); u.hash = '';
    return u.toString();
  }
}
export type { Out };
