// Fastify app factory. No globals, no listening: tests call `app.inject()`, main.ts calls `listen()`.
import { Readable } from 'node:stream';
import { clearCookie, csrfOf, csrfOk, isWebOrigin, readCookie, SAFE_METHODS, setCookie, type CookieMode } from './sessionCookie.ts';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest, FastifyServerOptions } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import type { AuthErrorCode, AuthResult, Session } from '../auth/service.ts';
import type { ErrorCode, IntroListItem, IntroRecord, Result } from '../introductions/service.ts';
import type { SearchOutcome } from '../search/service.ts';
import type { IntroAction } from '../introductions/stateMachine.ts';
import type { DbProbe } from './dbHealth.ts';
import { STATUS } from './status.ts';
import type { ApiCode } from './status.ts';
import { socialRoutes } from '../social/routes.ts';
import type { SocialDeps } from '../social/routes.ts';
import type { LimiterPort } from '../social/rateLimit.ts';
import { createHash } from 'node:crypto';
import { registerSecurityRoutes, SECURITY_PUBLIC } from '../auth/routes.ts';
import type { SecurityDeps } from '../auth/routes.ts';

/** What the HTTP layer needs from the introduction service (so tests can pass a fake). */
export interface IntroService {
  create(requesterId: string, input: { connectorId: string; targetId: string; message: string; purpose?: string | null }, idempotencyKey: string): Promise<Result<IntroRecord>>;
  transition(actorId: string, requestId: string, action: IntroAction, idempotencyKey: string): Promise<Result<IntroRecord>>;
  get(actorId: string, requestId: string): Promise<Result<IntroRecord>>;
  list(actorId: string, limit?: number): Promise<Result<IntroListItem[]>>;
}
/** Route search for the HTTP layer (so tests can pass a fake). */
export interface SearchPort { search(actorId: string, targetId: string): Promise<SearchOutcome> }
/** What the HTTP layer needs from the auth service (so tests can pass a fake). */
export interface AuthPort {
  register(input: { email: string; password: string; displayName: string }): Promise<AuthResult<{ userId: string }>>;
  login(email: string, password: string): Promise<AuthResult<Session>>;
  loginWithOAuth(accessToken: string): Promise<AuthResult<Session>>;
  authenticate(token: string): Promise<string | null>;
  logout(token: string, push?: { deviceToken?: string; webEndpoint?: string }): Promise<void>;
  logoutAll(userId: string): Promise<number>;
}
export interface AppOptions {
  /** false = no NEW email-and-password accounts (existing ones still sign in). Default true. */
  passwordSignup?: boolean;
  service: IntroService; auth: AuthPort; search?: SearchPort;
  /** Email codes, password reset and passkeys. Absent = those routes are not registered. */
  security?: SecurityDeps;
  /** Relationship API (usernames, Instagram verification, connections, blocks, profile, privacy). Absent = those routes are not registered. */
  social?: SocialDeps; logger?: FastifyServerOptions['logger'];
  /** Per-IP limit on register/login (default 10 per minute). Behind a proxy, configure Fastify `trustProxy` first or every client shares one bucket. */
  /** Per-IP limit on GET /v1/search (default 30 per minute). */
  searchRateLimit?: { max: number; timeWindow: number | string };
  authRateLimit?: { max: number; timeWindow: number | string };
  /** Exact origins allowed to call the API from a browser/Capacitor client. Empty/undefined = no CORS headers at all. Never '*'. */
  corsOrigins?: string[];
  /** Set true ONLY behind a trusted reverse proxy (Render, etc.) so rate limits see the real client IP (X-Forwarded-For). Never true when directly exposed: clients could spoof their IP. */
  trustProxy?: boolean;
  /** Rate limits shared across instances. Applied to register, login, OAuth and GET /v1/search IN ADDITION to the per-process limits above. */
  sharedLimiter?: LimiterPort;
  /** Database readiness check behind GET /readyz. Absent = the route is not registered. */
  ready?: () => Promise<DbProbe>;
  /** Coarse state of evidence processing, added to /readyz as `evidence` (never affects the status code: the API can serve while evidence processing waits). Absent = the field is not added. */
  evidence?: () => string;
  /** Browser sessions in an HttpOnly cookie: 'on' = also return the token (transition), 'only' = web origins get no token. Default off. */
  sessionCookie?: CookieMode;
}

const ACTIONS = ['connector_accept', 'connector_decline', 'target_accept', 'target_decline', 'requester_cancel'] as const;
const err = (code: ApiCode, detail?: string) => ({ error: detail ? { code, detail } : { code } });
declare module 'fastify' { interface FastifyRequest { userId: string | null; token: string | null; viaCookie: boolean } }
// The Instagram callback is a browser redirect from Instagram: it carries no bearer token and is authenticated by its single-use state instead.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;
const IG_CALLBACK = '/v1/identities/instagram/callback';

/** Query strings can carry secrets (the Instagram OAuth callback receives ?code=&state=); request logs keep the path and parameter NAMES only.
 *  Gate 4-6: before this, the default Fastify serializer wrote the full URL, OAuth code included, to the production log at level info. */
export function scrubUrl(url: string | undefined): string {
  if (!url) return '';
  const i = url.indexOf('?'); if (i < 0) return url;
  const names = url.slice(i + 1).split('&').filter(Boolean).map((kv) => { const k = kv.split('=')[0] ?? ''; try { return decodeURIComponent(k).replace(/[^\w.-]/g, '_').slice(0, 40); } catch { return '_'; } });
  return url.slice(0, i) + (names.length ? '?' + names.map((k) => `${k}=[redacted]`).join('&') : '');
}
function safeLogger(l: FastifyServerOptions['logger']): FastifyServerOptions['logger'] {
  if (!l) return false;
  if (l === true) l = {};
  if (typeof l !== 'object' || typeof (l as { info?: unknown }).info === 'function') return l; // a logger instance is the caller's own responsibility
  const cfg = l as { serializers?: Record<string, unknown> };
  const req = (r: { method?: string; url?: string; hostname?: string; ip?: string; socket?: { remotePort?: number } }) =>
    ({ method: r.method, url: scrubUrl(r.url), hostname: r.hostname, remoteAddress: r.ip, remotePort: r.socket?.remotePort });
  return { ...cfg, serializers: { req, ...(cfg.serializers ?? {}) } } as FastifyServerOptions['logger'];
}
/** Security checks must see the path the router MATCHED, never the raw URL: the router decodes %xx, so "/%761/me" reaches "/v1/me". Raw only when nothing matched. */
const routePath = (req: FastifyRequest): string => req.routeOptions.url ?? req.url.split('?')[0]!;
/** Fastify serves HEAD with the GET handler. */
const routeMethod = (req: FastifyRequest): string => (req.method === 'HEAD' ? 'GET' : req.method);
const AVATAR_ROUTE = '/v1/avatars/:key';
const PUBLIC = new Set(['/v1/invites/card/:ref', '/v1/telegram/webhook', '/v1/idv/callback', '/v1/idv/didit', '/v1/email/events', '/v1/email/unsubscribe/:key', '/v1/app/release', '/v1/app/download', '/v1/app/apkforge', '/v1/auth/register', '/v1/auth/login', '/v1/auth/oauth/supabase', IG_CALLBACK, AVATAR_ROUTE]);
/** One address may be tried this often per quarter hour, from anywhere. */
const LOGIN_PER_ADDRESS = 20;
/** Open to anonymous callers, but a valid session is still recognised. */
const OPTIONAL_AUTH = new Set(['/v1/app/problems', '/v1/invites/preview', '/v1/invites/decline']);

const BEFORE_TERMS = new Set([
  'POST /v1/auth/logout', 'POST /v1/auth/logout-all', 'GET /v1/me', 'GET /v1/policy', 'POST /v1/policy', 'GET /v1/capabilities',
  'GET /v1/account/export', 'POST /v1/account/delete', 'GET /v1/moderation/me', 'POST /v1/appeals',
]);

export function buildApp(o: AppOptions): FastifyInstance {
  const app = Fastify({ logger: safeLogger(o.logger), trustProxy: o.trustProxy ?? false, bodyLimit: 8 * 1024, ajv: { customOptions: { removeAdditional: false, coerceTypes: false } } });
  const limit = o.authRateLimit ?? { max: 10, timeWindow: '1 minute' };
  const searchLimit = o.searchRateLimit ?? { max: 30, timeWindow: '1 minute' };
  void app.register(rateLimit, { global: false, errorResponseBuilder: () => ({ statusCode: 429, rateLimited: true }) });

  // Tolerate an empty body under application/json (action endpoints like POST .../confirm carry none); malformed JSON is still a 400.
  try { app.removeContentTypeParser('application/json'); } catch { /* default parser already absent */ }
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text.trim() === '') return done(null, undefined);
    try { done(null, JSON.parse(text)); } catch { const e = new Error('bad json') as Error & { statusCode: number }; e.statusCode = 400; done(e, undefined); }
  });
  app.decorateRequest('userId', null); app.decorateRequest('token', null); app.decorateRequest('viaCookie', false);
  // CORS: exact-match allow-list, bearer tokens only (no cookies, so no credentials mode). Runs before auth so preflights need no token.
  const origins = new Set(o.corsOrigins ?? []), cookieMode: CookieMode = o.sessionCookie ?? 'off';
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origins.has(origin)) return;
    reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
    if (cookieMode !== 'off' && isWebOrigin(origin, origins)) reply.header('Access-Control-Allow-Credentials', 'true'); // credentials only for listed website origins
    if (req.method === 'OPTIONS') {
      return reply.code(204).header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
        .header('Access-Control-Allow-Headers', 'Authorization,Content-Type,Idempotency-Key,X-CSRF')
        .header('Access-Control-Expose-Headers', 'Idempotent-Replayed').header('Access-Control-Max-Age', '600').send();
    }
  });
  // Everything under /v1 needs a live session, except register/login. /healthz stays open.
  app.addHook('onRequest', async (req, reply) => {
    const path = routePath(req);
    if (!path.startsWith('/v1/') || PUBLIC.has(path) || (o.security && SECURITY_PUBLIC.includes(path))) return;
    const h = req.headers.authorization;
    let token = typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : '';
    if (!token && cookieMode !== 'off') {
      const c = readCookie(req.headers.cookie);
      if (c) {
        // A cookie is sent by the browser on its own, so a request that changes anything must prove it came from our page: a listed website origin and the CSRF header.
        if (!SAFE_METHODS.has(req.method) && !(isWebOrigin(req.headers.origin, origins) && csrfOk(c, req.headers['x-csrf']))) return reply.code(403).send(err('FORBIDDEN'));
        token = c; req.viaCookie = true;
      }
    }
    let uid: string | null = null;
    try { uid = token ? await o.auth.authenticate(token) : null; } catch { return reply.code(503).send(err('INTERNAL')); } // database trouble: retryable, never a sign-out
    if (uid === null) return OPTIONAL_AUTH.has(path) ? undefined : reply.code(401).send(err('UNAUTHENTICATED'));
    req.userId = uid; req.token = token;
  });
  if (cookieMode !== 'off') {
    // Every sign-in route answers with {token, userId, expiresAt}: for a website origin that becomes the cookie (and a CSRF value), whichever route it was.
    app.addHook('onSend', async (req, reply, payload) => {
      const path = req.url.split('?')[0]!;
      if (req.method === 'POST' && (path === '/v1/auth/logout' || path === '/v1/auth/logout-all') && req.viaCookie) {
        // Cleared only once the server really revoked the session (2xx) or already considers it dead (401). On 503 the session is still live: the cookie stays so the person can retry.
        if ((reply.statusCode >= 200 && reply.statusCode < 300) || reply.statusCode === 401) reply.header('Set-Cookie', clearCookie());
        return payload;
      }
      if (req.method !== 'POST' || reply.statusCode < 200 || reply.statusCode > 201 || !path.startsWith('/v1/') || !isWebOrigin(req.headers.origin, origins) || typeof payload !== 'string' || !payload.includes('"token"')) return payload;
      try {
        const j = JSON.parse(payload) as { token?: unknown; expiresAt?: unknown };
        if (typeof j.token !== 'string' || !TOKEN_SHAPE.test(j.token)) return payload;
        reply.header('Set-Cookie', setCookie(j.token, new Date(String(j.expiresAt))));
        const out: Record<string, unknown> = { ...j, csrf: csrfOf(j.token) }; if (cookieMode === 'only') delete out.token;
        return JSON.stringify(out);
      } catch { return payload; }
    });
    app.get('/v1/auth/csrf', async (req, reply) => reply.header('Cache-Control', 'no-store').code(req.viaCookie ? 200 : 401).send(req.viaCookie && req.token ? { csrf: csrfOf(req.token) } : { error: { code: 'UNAUTHENTICATED' } }));
  }
  // After the body is parsed: accounts under a moderation restriction are limited to what the restriction leaves open (fails closed on error).
  const gate = o.social?.trust?.gate;
  if (gate) app.addHook('preHandler', async (req, reply) => {
    const path = routePath(req);
    if (req.userId === null || !path.startsWith('/v1/') || OPTIONAL_AUTH.has(path)) return;
    if (await gate(req.userId, routeMethod(req), path, req.body)) return reply.code(403).send(err('ACCOUNT_RESTRICTED'));
  });
  // Signed in but the current terms are not accepted: only what is needed to read, accept, appeal or leave. Fails closed.
  const policy = o.social?.policy;
  if (policy) app.addHook('preHandler', async (req, reply) => {
    const path = routePath(req);
    if (req.userId === null || !path.startsWith('/v1/') || OPTIONAL_AUTH.has(path) || BEFORE_TERMS.has(`${routeMethod(req)} ${path}`)) return;
    if (!(await policy.accepted(req.userId))) return reply.code(403).send(err('TERMS_REQUIRED'));
  });
  const SHARED: Record<string, { max: number; windowMs: number }> = {
    'POST /v1/auth/register': { max: limit.max, windowMs: 60_000 }, 'POST /v1/auth/login': { max: limit.max, windowMs: 60_000 },
    'POST /v1/auth/oauth/supabase': { max: limit.max, windowMs: 60_000 }, 'GET /v1/search': { max: searchLimit.max, windowMs: 60_000 },
  };
  if (o.sharedLimiter) {
    const shared = o.sharedLimiter;
    app.addHook('preHandler', async (req, reply) => {
      const route = `${routeMethod(req)} ${routePath(req)}`, rule = SHARED[route];
      if (rule && !(await shared.hit(`${route}:${req.ip}`, rule.max, rule.windowMs)).ok) return reply.code(429).send(err('RATE_LIMITED'));
    });
  }

  // Uniform, non-leaking errors: validation => 400, unknown route => 404, anything else => 500 with no internals.
  app.setErrorHandler((e, req, reply) => {
    if ((e as { rateLimited?: boolean }).rateLimited) return reply.code(429).send(err('RATE_LIMITED'));
    const validation = (e as { validation?: unknown }).validation !== undefined;
    const status = (e as { statusCode?: number }).statusCode;
    if (validation || (status !== undefined && status >= 400 && status < 500)) return reply.code(validation ? 400 : status!).send(err('INVALID_INPUT'));
    req.log.error({ errName: (e as Error).name }, 'unhandled');
    return reply.code(500).send(err('INTERNAL'));
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send(err('NOT_FOUND')));

  const idemKey = (req: FastifyRequest): string => (typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : '');
  const send = (reply: import('fastify').FastifyReply, r: Result<IntroRecord>, okStatus = 200) =>
    r.ok ? reply.code(r.replayed ? 200 : okStatus).header('Idempotent-Replayed', String(r.replayed)).send({ introduction: r.value })
         : reply.code(STATUS[r.code]).send(err(r.code));

  // Two mail routes need the body as it was sent: a delivery report is signed over its exact bytes, and a mail app's one-click unsubscribe is a small form post (its content is not used).
  app.addHook('preParsing', async (req, _reply, payload) => {
    const path = req.routeOptions.url;
    if (path === '/v1/email/unsubscribe/:key') { req.headers['content-type'] = 'application/json'; req.headers['content-length'] = '2'; payload.resume(); return Readable.from([Buffer.from('{}')]); }
    if (path !== '/v1/email/events') return payload;
    const parts: Buffer[] = []; let n = 0;
    for await (const c of payload as AsyncIterable<Buffer>) { n += c.length; if (n > 64 * 1024) throw Object.assign(new Error('too large'), { statusCode: 413 }); parts.push(Buffer.from(c)); }
    const raw = Buffer.concat(parts); (req as { rawBody?: string }).rawBody = raw.toString('utf8'); return Readable.from([raw]);
  });

  // Routes live in a child plugin so they are defined AFTER @fastify/rate-limit has loaded (its per-route config is read by an onRoute hook).
  app.register(async (r) => {
    r.get('/healthz', async () => ({ status: 'ok' })); // liveness only: deliberately never touches the database
    if (o.ready) {
      const ready = o.ready;
      // Readiness: can the API actually use its database? Public, rate-limited, and answers with a coarse reason only (no host, user, message or table names).
      r.get('/readyz', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (_req, reply) => {
        const p = await ready().catch((): DbProbe => ({ ok: false, reason: 'other', code: null }));
        return p.ok ? reply.header('Cache-Control', 'no-store').send(o.evidence ? { status: 'ok', evidence: o.evidence() } : { status: 'ok' }) : reply.code(503).header('Cache-Control', 'no-store').send({ status: 'unavailable', reason: p.reason });
      });
    }

    const strict = (props: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });
    r.post('/v1/auth/register', { config: { rateLimit: limit },
      schema: { body: strict({ email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 128 }, displayName: { type: 'string', maxLength: 100 } }) } },
    async (req, reply) => {
      if (o.passwordSignup === false) return reply.code(403).send(err('SIGNUP_DISABLED'));
      // With mail working, an account is made only after a code sent to the address is confirmed (/v1/auth/signup/*).
      if (o.security?.security.emailCodes) return reply.code(409).send(err('CODE_REQUIRED'));
      const r = await o.auth.register(req.body as { email: string; password: string; displayName: string });
      return r.ok ? reply.code(201).send({ userId: r.value.userId }) : reply.code(STATUS[r.code]).send(err(r.code, r.detail));
    });
    r.post('/v1/auth/login', { config: { rateLimit: limit },
      schema: { body: strict({ email: { type: 'string', maxLength: 254 }, password: { type: 'string', maxLength: 128 } }) } },
    async (req, reply) => {
      const b = req.body as { email: string; password: string };
      // Guessing one account's password from many places. Counted for unknown addresses too, so the answer says nothing about them.
      const address = createHash('sha256').update(b.email.trim().toLowerCase()).digest('hex');
      if (o.sharedLimiter && !(await o.sharedLimiter.hit(`login-address:${address}`, LOGIN_PER_ADDRESS, 900_000)).ok) return reply.code(429).send(err('RATE_LIMITED'));
      const r = await o.auth.login(b.email, b.password);
      return r.ok ? reply.header('Cache-Control', 'no-store').send({ token: r.value.token, userId: r.value.userId, expiresAt: r.value.expiresAt }) : reply.code(STATUS[r.code]).send(err(r.code, r.detail));
    });
    r.post('/v1/auth/oauth/supabase', { config: { rateLimit: limit }, schema: { body: strict({ accessToken: { type: 'string', maxLength: 4096 } }) } },
    async (req, reply) => {
      const r = await o.auth.loginWithOAuth((req.body as { accessToken: string }).accessToken);
      return r.ok ? reply.header('Cache-Control', 'no-store').send({ token: r.value.token, userId: r.value.userId, expiresAt: r.value.expiresAt }) : reply.code(STATUS[r.code]).send(err(r.code, r.detail));
    });
    // Revocation failures are retryable 503s, never a quiet success: the session is then still live, so the cookie stays and the client stays signed in.
    r.post('/v1/auth/logout', async (req, reply) => {
      // The body is optional. A device that registered for notifications names its own token/endpoint so they are removed in the same transaction as the revocation.
      const b = (req.body ?? {}) as Record<string, unknown>;
      const okId = (v: unknown, max: number) => typeof v === 'string' && v.length >= 8 && v.length <= max ? v : undefined;
      const push = { deviceToken: okId(b.pushToken, 4096), webEndpoint: okId(b.webPushEndpoint, 2048) };
      try { await o.auth.logout(req.token!, push); } catch { return reply.code(503).header('Retry-After', '2').send(err('UNAVAILABLE')); } return reply.code(204).send(); });
    r.post('/v1/auth/logout-all', async (req, reply) => { try { return { revoked: await o.auth.logoutAll(req.userId!) }; } catch { return reply.code(503).header('Retry-After', '2').send(err('UNAVAILABLE')); } });
    r.get('/v1/me', async (req) => ({ userId: req.userId }));
    if (o.security) registerSecurityRoutes(r, { ...o.security, limiter: o.sharedLimiter, perMinute: limit });

    if (!o.social) r.post('/v1/introductions', {
      schema: { body: { type: 'object', additionalProperties: false, required: ['connectorId', 'targetId', 'message'],
        properties: { connectorId: { type: 'string', maxLength: 64 }, targetId: { type: 'string', maxLength: 64 }, message: { type: 'string', maxLength: 1000 } } } },
    }, async (req, reply) => send(reply, await o.service.create(req.userId!, req.body as { connectorId: string; targetId: string; message: string }, idemKey(req)), 201));

    r.post('/v1/introductions/:id/transitions', {
      schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } },
        body: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { type: 'string', enum: [...ACTIONS] } } } },
    }, async (req, reply) => send(reply, await o.service.transition(req.userId!, (req.params as { id: string }).id, (req.body as { action: IntroAction }).action, idemKey(req))));

    r.get('/v1/introductions', { schema: { querystring: { type: 'object', additionalProperties: false, properties: { limit: { type: 'string', pattern: '^[0-9]{1,3}$' } } } } }, // string: this app disables type coercion

      async (req, reply) => {
        const lim = (req.query as { limit?: string }).limit;
        const res = await o.service.list(req.userId!, lim === undefined ? undefined : Number(lim)); // service rejects 0 and >100 as INVALID_INPUT
        return res.ok ? reply.header('Cache-Control', 'no-store').send({ introductions: res.value }) : reply.code(STATUS[res.code]).send(err(res.code));
      });

    if (o.social) {
      const social = o.social;
      for (const route of socialRoutes({ ...social, intro: social.intro ?? o.service, search: social.search ?? o.search })) {
        // One large upload takes about three times its size in memory while it is read. The limits per member are counted after that, so many at once are turned away here, before the first byte of the body.
        const many = route.atOnce; let now = 0;
        const door = many ? { onRequest: async (_req: FastifyRequest, reply: import('fastify').FastifyReply) => { if (now >= many.most) return reply.code(many.busy.status).header('Cache-Control', 'no-store').send(many.busy.body); now++; let gone = false; const done = () => { if (!gone) { gone = true; now--; } }; reply.raw.once('finish', done); reply.raw.once('close', done); } } : {};
        r.route({ method: route.method, url: route.path, ...door, ...(route.bodyLimit ? { bodyLimit: route.bodyLimit } : {}), handler: async (req, reply) => {
          const q: Record<string, string> = {};
          for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) if (typeof v === 'string') q[k] = v;
          const out = await route.handle({ userId: req.userId ?? '', ip: req.ip, headers: { 'x-telegram-bot-api-secret-token': String(req.headers['x-telegram-bot-api-secret-token'] ?? ''), 'x-timestamp': String(req.headers['x-timestamp'] ?? ''), 'x-signature-v2': String(req.headers['x-signature-v2'] ?? ''), 'x-signature-v2-previous': String(req.headers['x-signature-v2-previous'] ?? ''), 'svix-id': String(req.headers['svix-id'] ?? ''), 'svix-timestamp': String(req.headers['svix-timestamp'] ?? ''), 'svix-signature': String(req.headers['svix-signature'] ?? '') }, rawBody: (req as { rawBody?: string }).rawBody, params: (req.params ?? {}) as Record<string, string>, query: q, body: req.body, idempotencyKey: idemKey(req) });
          for (const [k, v] of Object.entries(out.headers ?? {})) reply.header(k, v);
          return reply.code(out.status).send(out.body === undefined ? undefined : out.body);
        } });
      }
    }

    if (o.social) {
      const profile = o.social.profile;
      // Images are loaded by <img> tags, which carry no token: the 256-bit address is what grants access.
      r.get(AVATAR_ROUTE, { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }, async (req, reply) => {
        const image = await profile.photo((req.params as { key: string }).key);
        if (!image) return reply.code(404).send(err('NOT_FOUND'));
        return reply.header('Cache-Control', 'private, max-age=3600').header('X-Content-Type-Options', 'nosniff').header('Content-Security-Policy', "default-src 'none'")
          .header('Cross-Origin-Resource-Policy', 'cross-origin').type('image/jpeg').send(image);
      });
      const ig = o.social.instagram;
      r.get(IG_CALLBACK, { config: { rateLimit: limit }, schema: { querystring: { type: 'object', additionalProperties: true, properties: { code: { type: 'string', maxLength: 2048 }, state: { type: 'string', maxLength: 128 }, error: { type: 'string', maxLength: 64 } } } } },
      async (req, reply) => {
        const q = (req.query ?? {}) as { code?: string; state?: string; error?: string };
        const out = await ig.complete({ code: q.code, state: q.state, denied: q.error !== undefined });
        reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
        const to = ig.returnUrl(out);
        if (to) return reply.code(302).header('Location', to).send();
        return reply.code(200).type('text/plain; charset=utf-8').send(out.status === 'verified' ? 'Instagram verified. You can close this window and return to Olora.' : 'Instagram verification did not complete. You can close this window and try again in Olora.');
      });
    }

    if (o.search) {
      const search = o.search;
      // Lookup by id only (no directory/name search). Empty results never say WHY (missing, hidden, blocked, or simply no path).
      r.get('/v1/search', { config: { rateLimit: searchLimit },
        schema: { querystring: { type: 'object', additionalProperties: false, required: ['targetId'], properties: { targetId: { type: 'string', maxLength: 64 } } } } },
      async (req, reply) => {
        const res = await search.search(req.userId!, (req.query as { targetId: string }).targetId);
        return res.ok ? reply.header('Cache-Control', 'no-store').send(res.value) : reply.code(STATUS[res.code]).send(err(res.code));
      });
    }

    r.get('/v1/introductions/:id', { schema: { params: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } } } } },
      async (req, reply) => send(reply, await o.service.get(req.userId!, (req.params as { id: string }).id)));
  });

  return app;
}
