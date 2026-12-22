// Relationship API as a framework-agnostic route table: each handler gets an already-authenticated request and returns {status, body}.
// server/app.ts registers it on Fastify; tests can drive the very same handlers through any HTTP adapter.
// Order of defence for every handler: authenticated user (done by the caller) -> rate limit -> Zod parse -> service (ownership + transactions).
import type { z } from 'zod';
import {
  BlockBody, ByUsernameSearchBody, IntroPeopleBody, ConnectionRequestBody, ConnectionsQuery, DeleteAccountBody, IdentityBody, IdentityVisibilityBody, IdParams, InstagramStartBody, IntroCreateBody,
  NotificationsReadBody, NotificationPrefsBody, PermissionBody, PhotoBody, PolicyAcceptBody, PrivacyBody, ProfilePatchBody, ReportBody, UsernameBody, UsernameCheckQuery, UsernameParams, idemKeySchema,
} from '../contracts/index.ts';
import type { UsernameService } from './username.ts';
import type { InstagramService } from './instagram.ts';
import type { ConnectionService } from './connections.ts';
import type { ProfileService } from './profile.ts';
import type { SafetyService } from './safety.ts';
import type { AccountService } from './account.ts';
import type { PolicyService } from '../account/policy.ts';
import type { InboxService } from '../account/inbox.ts';
import { DEFAULT_LIMITS, RateLimiter, type LimiterPort, type Limits } from './rateLimit.ts';
import { trustRoutes, type TrustDeps } from '../trust/routes.ts';
import { STATUS, type ApiCode } from '../server/status.ts';
import type { IntroService, SearchPort } from '../server/app.ts';
import type { Out } from './db.ts';

export interface RouteRequest { userId: string; ip: string; headers: Record<string, string>; params: Record<string, string>; query: Record<string, string>; body: unknown; idempotencyKey: string }
export interface RouteResponse { status: number; body?: unknown; headers?: Record<string, string> }
export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; handle(r: RouteRequest): Promise<RouteResponse>;
  /** Reachable without a session. A valid session, if sent, is still recognised; otherwise `userId` is ''. */
  public?: true;
  /** Request size limit in bytes when the default (8 KiB) is too small. */
  bodyLimit?: number;
}

export interface SocialDeps {
  usernames: UsernameService; instagram: InstagramService; connections: ConnectionService; profile: ProfileService; safety: SafetyService; account: AccountService;
  /** Terms acceptance. Present = signed-in requests are refused until the current version is accepted. */
  policy?: PolicyService;
  /** In-app notifications. */
  inbox?: InboxService;
  /** Connection strength and introduction chance. Absent = routes and connections simply carry no estimate. */
  strength?: import('../strength/service.ts').StrengthService;
  /** The introduction tree (people you know, and who they can introduce you to). */
  tree?: import('../strength/tree.ts').TreeService;
  /** Who you could be introduced to, and through whom (the Introduction page). */
  introPeople?: import('../introductions/people.ts').IntroPeopleService;
  intro?: IntroService; search?: SearchPort; limiter?: LimiterPort; limits?: Partial<Limits>;
  /** Slice 5.3: trust, moderation, discovery and growth routes. Absent = those routes are not registered. */
  trust?: TrustDeps;
}

const MIN = 60_000, QUARTER = 15 * MIN, HOUR = 60 * MIN;
export const NO_STORE = { 'Cache-Control': 'no-store' };
export const errBody = (code: ApiCode, extra: Record<string, unknown> = {}) => ({ error: { code, ...extra } });
export const fail = (code: ApiCode, extra?: Record<string, unknown>, headers?: Record<string, string>): RouteResponse => ({ status: STATUS[code], body: errBody(code, extra), headers });

/** Parse with Zod. Only field NAMES are echoed on failure, never the submitted values (they may be tokens or personal data). */
export function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): { ok: true; data: z.infer<S> } | { ok: false; res: RouteResponse } {
  const r = schema.safeParse(value ?? {});
  if (r.success) return { ok: true, data: r.data };
  const fields = [...new Set(r.error.issues.map((i) => String(i.path[0] ?? '')).filter(Boolean))].slice(0, 8);
  return { ok: false, res: fail('INVALID_INPUT', { fields }) };
}
export const fromOut = <T>(o: Out<T>, okStatus: number, wrap: (v: T) => unknown, headers: Record<string, string> = NO_STORE): RouteResponse =>
  o.ok ? { status: okStatus, body: wrap(o.value), headers } : fail(o.code);

export function socialRoutes(d: SocialDeps & { intro: IntroService }): Route[] {
  const lim: Limits = { ...DEFAULT_LIMITS, ...d.limits };
  const rl = d.limiter ?? new RateLimiter();
  const limited = (retryAfterMs: number): RouteResponse => fail('RATE_LIMITED', undefined, { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) });
  const hit = async (key: string, max: number, windowMs: number): Promise<RouteResponse | null> => { const r = await rl.hit(key, max, windowMs); return r.ok ? null : limited(r.retryAfterMs); };

  const mutate = (r: RouteRequest) => hit(`mut:${r.userId}`, lim.mutateUser, MIN);
  const safety = async (r: RouteRequest) => (await hit(`safe:${r.userId}`, lim.safetyUser, MIN)) ?? hit(`safeip:${r.ip}`, lim.lookupIp, MIN);
  /** Username lookups: per user + per IP, plus a lockout once a caller (user OR ip) piles up failed lookups (enumeration / guessing). */
  const lookupGate = async (r: RouteRequest): Promise<RouteResponse | null> => {
    if ((await rl.blocked(`lfu:${r.userId}`, lim.lookupFailUser)) || (await rl.blocked(`lfi:${r.ip}`, lim.lookupFailIp))) return limited(QUARTER);
    return (await hit(`look:${r.userId}`, lim.lookupUser, MIN)) ?? hit(`lookip:${r.ip}`, lim.lookupIp, MIN);
  };
  const lookupFailed = async (r: RouteRequest) => { await rl.hit(`lfu:${r.userId}`, lim.lookupFailUser, QUARTER); await rl.hit(`lfi:${r.ip}`, lim.lookupFailIp, QUARTER); };
  const idem = (r: RouteRequest): { ok: true; key: string } | { ok: false; res: RouteResponse } =>
    idemKeySchema.safeParse(r.idempotencyKey).success ? { ok: true, key: r.idempotencyKey } : { ok: false, res: fail('INVALID_INPUT', { fields: ['Idempotency-Key'] }) };
  const withId = <T>(r: RouteRequest, fn: (id: string) => Promise<Out<T>>, wrap: (v: T) => unknown) => {
    const p = parse(IdParams, r.params); if (!p.ok) return Promise.resolve(fail('NOT_FOUND')); // a malformed id is just "not found"
    return fn(p.data.id).then((o) => fromOut(o, 200, wrap));
  };
  /** Lookup-style routes: a NOT_FOUND counts against the caller so enumeration is throttled. */
  const lookupResult = async <T>(r: RouteRequest, o: Out<T>, okStatus: number, wrap: (v: T) => unknown): Promise<RouteResponse> => {
    if (!o.ok && o.code === 'NOT_FOUND') await lookupFailed(r);
    return fromOut(o, okStatus, wrap);
  };

  const routes: Route[] = [
    // ---------------------------------------------------------------- usernames
    { method: 'GET', path: '/v1/username/check', async handle(r) {
      const g = await hit(`uname:${r.userId}`, 40, MIN); if (g) return g;
      const p = parse(UsernameCheckQuery, r.query); if (!p.ok) return p.res;
      return fromOut(await d.usernames.check(r.userId, p.data.username), 200, (v) => v);
    } },
    { method: 'PUT', path: '/v1/profile/username', async handle(r) {
      const g = (await mutate(r)) ?? (await hit(`unameset:${r.userId}`, 10, HOUR)); if (g) return g;
      const p = parse(UsernameBody, r.body); if (!p.ok) return p.res;
      const o = await d.usernames.set(r.userId, p.data.username);
      return o.ok ? fromOut(await d.profile.get(r.userId), 200, (profile) => ({ profile })) : fail(o.code);
    } },
    { method: 'GET', path: '/v1/users/by-username/:username', async handle(r) {
      const g = await lookupGate(r); if (g) return g;
      const p = parse(UsernameParams, r.params); if (!p.ok) { await lookupFailed(r); return fail('NOT_FOUND'); } // a malformed handle is just "not found"
      return lookupResult(r, await d.usernames.lookup(r.userId, p.data.username), 200, (v) => v);
    } },

    // ---------------------------------------------------------------- connections
    { method: 'GET', path: '/v1/network/tree', async handle(r) {
      if (!d.tree) return { status: 404, body: { error: { code: 'NOT_FOUND' } }, headers: NO_STORE };
      const num = (v: unknown, dflt: number): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.trunc(n) : dflt; };
      const focus = typeof r.query?.focus === 'string' && r.query.focus !== '' ? r.query.focus : undefined;
      const o = await d.tree.tree(r.userId, { introducers: num(r.query?.introducers, 8), perIntroducer: num(r.query?.perIntroducer, focus ? 12 : 4), focus });
      return o.ok ? { status: 200, body: o.value, headers: NO_STORE } : fail(o.code);
    } },
    // Suggestions for the Introduction page, or with `q` a search. POST, so that what someone types never lands in an address or a log.
    { method: 'POST', path: '/v1/introductions/people', async handle(r) {
      if (!d.introPeople) return { status: 404, body: { error: { code: 'NOT_FOUND' } }, headers: NO_STORE };
      const p = parse(IntroPeopleBody, r.body); if (!p.ok) return p.res;
      const g = await hit(`intropeople:${p.data.q === undefined ? 'all' : 'q'}:${r.userId}`, p.data.q === undefined ? 240 : 180, HOUR); if (g) return g;
      const o = await d.introPeople.people(r.userId, p.data.q);
      return o.ok ? { status: 200, body: o.value, headers: NO_STORE } : fail(o.code);
    } },
    { method: 'GET', path: '/v1/connections', async handle(r) {
      const p = parse(ConnectionsQuery, r.query); if (!p.ok) return p.res;
      const o = await d.connections.list(r.userId, p.data.status);
      if (!o.ok || !d.strength) return fromOut(o, 200, (connections) => ({ connections }));
      // Strength of the person's OWN confirmed ties only (with reasons); pending and ended ones carry none.
      const confirmed = o.value.filter((c) => c.status === 'confirmed');
      let by = new Map<string, import('../strength/model.ts').Strength>();
      try { by = await d.strength.forConnections(r.userId, confirmed.map((c) => c.id)); } catch { /* strength is an extra: the list still works without it */ }
      return fromOut(o, 200, (connections) => ({ connections: connections.map((c) => { const s = by.get(c.id); return s ? { ...c, strength: { band: s.band, reasons: s.reasons } } : c; }) }));
    } },
    { method: 'POST', path: '/v1/connections/request', async handle(r) {
      const g = (await lookupGate(r)) ?? (await hit(`req:${r.userId}`, lim.requestUser, HOUR)) ?? (await mutate(r)); if (g) return g;
      const p = parse(ConnectionRequestBody, r.body); if (!p.ok) return p.res;
      return lookupResult(r, await d.connections.request(r.userId, p.data), 201, (connection) => ({ connection }));
    } },
    { method: 'GET', path: '/v1/connections/:id', async handle(r) { return withId(r, (id) => d.connections.get(r.userId, id), (connection) => ({ connection })); } },
    { method: 'POST', path: '/v1/connections/:id/confirm', async handle(r) { const g = await mutate(r); if (g) return g; return withId(r, (id) => d.connections.confirm(r.userId, id), (connection) => ({ connection })); } },
    { method: 'POST', path: '/v1/connections/:id/decline', async handle(r) { const g = await mutate(r); if (g) return g; return withId(r, (id) => d.connections.decline(r.userId, id), (connection) => ({ connection })); } },
    { method: 'POST', path: '/v1/connections/:id/revoke', async handle(r) { const g = await mutate(r); if (g) return g; return withId(r, (id) => d.connections.revoke(r.userId, id), (connection) => ({ connection })); } },
    { method: 'PUT', path: '/v1/connections/:id/permission', async handle(r) {
      const g = await mutate(r); if (g) return g; const b = parse(PermissionBody, r.body); if (!b.ok) return b.res;
      return withId(r, (id) => d.connections.setPermission(r.userId, id, b.data.allowIntroductions), (connection) => ({ connection }));
    } },

    // ---------------------------------------------------------------- blocks & reports
    { method: 'GET', path: '/v1/blocks', async handle(r) { return fromOut(await d.safety.list(r.userId), 200, (blocks) => ({ blocks })); } },
    { method: 'POST', path: '/v1/blocks', async handle(r) {
      const g = await safety(r); if (g) return g; const p = parse(BlockBody, r.body); if (!p.ok) return p.res;
      return fromOut(await d.safety.block(r.userId, p.data.subject), 201, (block) => ({ block }));
    } },
    { method: 'DELETE', path: '/v1/blocks/:id', async handle(r) {
      const g = await safety(r); if (g) return g;
      const p = parse(IdParams, r.params); if (!p.ok) return { status: 200, body: { removed: false }, headers: NO_STORE }; // unknown id: same silent no-op
      return fromOut(await d.safety.unblock(r.userId, p.data.id), 200, (v) => v);
    } },
    { method: 'POST', path: '/v1/reports', async handle(r) {
      const g = await safety(r); if (g) return g; const k = idem(r); if (!k.ok) return k.res;
      const p = parse(ReportBody, r.body); if (!p.ok) return p.res;
      const o = await d.safety.report(r.userId, p.data, k.key);
      return fromOut(o, 201, (report) => ({ report }));
    } },

    // ---------------------------------------------------------------- profile, privacy, identities, account
    { method: 'GET', path: '/v1/profile', async handle(r) { return fromOut(await d.profile.get(r.userId), 200, (profile) => ({ profile })); } },
    { method: 'PATCH', path: '/v1/profile', async handle(r) {
      const g = await mutate(r); if (g) return g; const p = parse(ProfilePatchBody, r.body); if (!p.ok) return p.res;
      return fromOut(await d.profile.update(r.userId, p.data), 200, (profile) => ({ profile }));
    } },
    { method: 'PUT', path: '/v1/profile/photo', bodyLimit: 150 * 1024, async handle(r) {
      const g = (await mutate(r)) ?? (await hit(`photo:${r.userId}`, 20, HOUR)); if (g) return g;
      const p = parse(PhotoBody, r.body); if (!p.ok) return p.res;
      return fromOut(await d.profile.setPhoto(r.userId, p.data.image), 200, (profile) => ({ profile }));
    } },
    { method: 'DELETE', path: '/v1/profile/photo', async handle(r) {
      const g = await mutate(r); if (g) return g;
      return fromOut(await d.profile.removePhoto(r.userId), 200, (profile) => ({ profile }));
    } },
    { method: 'PUT', path: '/v1/privacy', async handle(r) {
      const g = await mutate(r); if (g) return g; const p = parse(PrivacyBody, r.body); if (!p.ok) return p.res;
      return fromOut(await d.profile.setPrivacy(r.userId, p.data), 200, (profile) => ({ profile }));
    } },
    { method: 'POST', path: '/v1/identities', async handle(r) {
      const g = await safety(r); if (g) return g; const p = parse(IdentityBody, r.body); if (!p.ok) return p.res;
      return fromOut(await d.profile.addIdentity(r.userId, p.data), 201, (profile) => ({ profile }));
    } },
    { method: 'POST', path: '/v1/identities/instagram/start', async handle(r) {
      const g = await hit(`igstart:${r.userId}`, lim.instagramStart, HOUR); if (g) return g;
      const p = parse(InstagramStartBody, r.body); if (!p.ok) return p.res;
      return fromOut(await d.instagram.start(r.userId, p.data.client), 200, (v) => v);
    } },
    { method: 'PUT', path: '/v1/identities/:id/visibility', async handle(r) {
      const g = await mutate(r); if (g) return g; const i = parse(IdParams, r.params); if (!i.ok) return fail('NOT_FOUND');
      const b = parse(IdentityVisibilityBody, r.body); if (!b.ok) return b.res;
      return fromOut(await d.profile.setIdentityPublic(r.userId, i.data.id, b.data.isPublic), 200, (profile) => ({ profile }));
    } },
    { method: 'DELETE', path: '/v1/identities/:id', async handle(r) {
      const g = await safety(r); if (g) return g; const p = parse(IdParams, r.params); if (!p.ok) return fail('NOT_FOUND');
      return fromOut(await d.profile.removeIdentity(r.userId, p.data.id), 200, (profile) => ({ profile }));
    } },
    { method: 'GET', path: '/v1/account/export', async handle(r) {
      const g = await hit(`export:${r.userId}`, 5, HOUR); if (g) return g;
      return fromOut(await d.account.export(r.userId), 200, (v) => v, { ...NO_STORE, 'Content-Disposition': 'attachment; filename="olora-export.json"' });
    } },
    { method: 'POST', path: '/v1/account/delete', async handle(r) {
      if (await rl.blocked(`pwf:${r.userId}`, 5)) return limited(QUARTER);
      const g = await hit(`del:${r.userId}`, 10, HOUR); if (g) return g; const p = parse(DeleteAccountBody, r.body); if (!p.ok) return p.res;
      const o = await d.account.deleteAccount(r.userId, p.data.password);
      if (!o.ok && o.code === 'INVALID_CREDENTIALS') {
        await rl.hit(`pwf:${r.userId}`, 5, QUARTER);
        // 403, not 401: the session is fine, only the re-entered password is wrong. The web client signs out on 401.
        return { status: 403, body: errBody('INVALID_CREDENTIALS'), headers: NO_STORE };
      }
      return fromOut(o, 200, (v) => v);
    } },
  ];

  const { policy, inbox } = d;
  if (policy) routes.push(
    { method: 'GET', path: '/v1/policy', async handle(r) { return fromOut(await policy.status(r.userId), 200, (v) => v); } },
    { method: 'POST', path: '/v1/policy', async handle(r) {
      const g = await mutate(r); if (g) return g; const p = parse(PolicyAcceptBody, r.body); if (!p.ok) return p.res;
      return fromOut(await policy.accept(r.userId, p.data.version), 200, (v) => v);
    } },
  );
  if (inbox) routes.push(
    { method: 'GET', path: '/v1/notifications', async handle(r) { return fromOut(await inbox.get(r.userId), 200, (v) => v); } },
    { method: 'GET', path: '/v1/notifications/preferences', async handle(r) { return fromOut(await inbox.prefs(r.userId), 200, (v) => ({ preferences: v })); } },
    { method: 'PUT', path: '/v1/notifications/preferences', async handle(r) {
      const g = await mutate(r); if (g) return g; const p = parse(NotificationPrefsBody, r.body); if (!p.ok) return p.res;
      return fromOut(await inbox.setPrefs(r.userId, p.data), 200, (v) => ({ preferences: v }));
    } },
    { method: 'POST', path: '/v1/notifications/read', async handle(r) {
      const g = await mutate(r); if (g) return g; const p = parse(NotificationsReadBody, r.body); if (!p.ok) return p.res;
      return fromOut(await inbox.markRead(r.userId, p.data.upTo), 200, (v) => v);
    } },
  );

  if (d.search) {
    const search = d.search;
    routes.push({ method: 'POST', path: '/v1/search/by-username', async handle(r) {
      const g = await lookupGate(r); if (g) return g; const p = parse(ByUsernameSearchBody, r.body); if (!p.ok) return p.res;
      const t = await d.usernames.resolve(r.userId, p.data.username);
      if (!t.ok) return lookupResult(r, t, 200, () => null);
      const res = await search.search(r.userId, t.value.targetId);
      if (!res.ok) return fail(res.code);
      let value = res.value;
      if (d.strength && value.status === 'found') {
        // Add what the person may know about each route and put the best-looking, requestable ones first. An estimate that fails never breaks the search.
        try {
          const ins = await d.strength.routes(r.userId, t.value.targetId, value.routes.map((x) => ({ connectorId: x.connector.id, hops: x.hops })));
          const rank = (x: { connector: { id: string }; canRequest: boolean; hops: number }): number => (x.canRequest ? 1000 : 0) + (ins.get(x.connector.id)?.score ?? 0) * 100 - x.hops;
          const av = await d.strength.avatars(value.routes.map((x) => x.connector.id));
          const routes = value.routes.map((x) => { const i = ins.get(x.connector.id); const c = { ...x.connector, avatarUrl: av.get(x.connector.id) ?? null }; return i ? { ...x, connector: c, insight: { you: i.you, chance: i.chance } } : { ...x, connector: c }; }).sort((x, y) => rank(y) - rank(x));
          value = { ...value, routes };
        } catch { /* routes stay as they were */ }
      }
      return { status: 200, body: { target: t.value.person, ...value }, headers: NO_STORE };
    } });
  }

  // Introduction creation lives here (not in app.ts) so it can accept a target USERNAME as well as an id.
  routes.push({ method: 'POST', path: '/v1/introductions', async handle(r) {
    const g = await mutate(r); if (g) return g;
    const p = parse(IntroCreateBody, r.body); if (!p.ok) return p.res;
    let targetId = p.data.targetId;
    if (p.data.targetUsername !== undefined) {
      const t = await lookupGate(r); if (t) return t;
      const res = await d.usernames.resolve(r.userId, p.data.targetUsername);
      if (!res.ok) { await lookupFailed(r); return fail('NOT_ELIGIBLE'); } // a missing/hidden/blocked person looks exactly like "no eligible path"
      targetId = res.value.targetId;
    }
    const o = await d.intro.create(r.userId, { connectorId: p.data.connectorId, targetId: targetId!, message: p.data.message, purpose: p.data.purpose ?? null }, r.idempotencyKey);
    if (o.ok && !o.replayed && d.strength) { try { await d.strength.remember(String((o.value as { id?: unknown }).id ?? ''), r.userId, p.data.connectorId, targetId!); } catch { /* the estimate is only kept for later calibration */ } }
    return o.ok ? { status: o.replayed ? 200 : 201, body: { introduction: o.value }, headers: { ...NO_STORE, 'Idempotent-Replayed': String(o.replayed) } } : fail(o.code);
  } });

  if (d.trust) routes.push(...trustRoutes(d.trust, { hit, lookupGate, lookupFailed, mutate }));

  return routes;
}
