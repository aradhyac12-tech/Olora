// TEST-ONLY server for browser e2e. One origin: static files from the web app, and every API call forwarded into the REAL Fastify app
// (real AuthService, routes, services and PostgreSQL). The only fake is the outbound mailer, which keeps messages in memory so the test
// can read one-time codes from /__test/mail. Never deploy this file.
import { LocalVision, type Vision } from '../../src/vision/client.ts';
import { noTelegram } from '../../src/trust/telegram.ts';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { buildApp } from '../../src/server/app.ts';
import { AuthService } from '../../src/auth/service.ts';
import { IntroductionService } from '../../src/introductions/service.ts';
import { SearchService, pgSearchDeps } from '../../src/search/service.ts';
import { UsernameService } from '../../src/social/username.ts';
import { StrengthService } from '../../src/strength/service.ts';
import { TreeService } from '../../src/strength/tree.ts';
import { InstagramService } from '../../src/social/instagram.ts';
import { ConnectionService } from '../../src/social/connections.ts';
import { ProfileService } from '../../src/social/profile.ts';
import { SafetyService } from '../../src/social/safety.ts';
import { AccountService } from '../../src/social/account.ts';
import { PgRateLimiter } from '../../src/social/pgRateLimit.ts';
import { parseMatchKeys } from '../../src/discovery/matchTokens.ts';
import { parseCookieMode } from '../../src/server/sessionCookie.ts';
import { webPushFromEnv } from '../../src/push/webpush.ts';
import { buildTrust } from '../../src/trust/wire.ts';
import { PolicyService } from '../../src/account/policy.ts';
import { InboxService } from '../../src/account/inbox.ts';
import { AccountSecurityService } from '../../src/auth/security.ts';
import { PasskeyService } from '../../src/auth/passkeys.ts';
import type { Mailer, MailMessage } from '../../src/trust/mailer.ts';
// @ts-expect-error plain JavaScript: the function that Vercel serves
import { handle as handleInvite } from '../../../../api/invite.js';



const webDir = process.argv[2]!, port = Number(process.argv[3] ?? 4173);
const pgName: string = 'pg'; const pg = await import(pgName);
const pool = new pg.default.Pool({ connectionString: process.env.DATABASE_URL, max: 10 });
const outbox: MailMessage[] = [];
const mailer: Mailer = { name: 'e2e-capture', configured: true, send: async (m) => { outbox.push(m); } };
const intro = new IntroductionService(pool), search = new SearchService(pgSearchDeps(pool)), connections = new ConnectionService(pool), safety = new SafetyService(pool);
const real = new PgRateLimiter(pool);
// One browser run signs up many people from one address, so the sign-in ceilings are raised too.
const limiter = { hit: (key: string, max: number, windowMs: number) => real.hit(key, key.startsWith('/v1/auth/') || key.startsWith('login') ? 10_000 : max, windowMs), blocked: (key: string, max: number) => real.blocked(key, max) };
// Ceilings are raised so one browser run is not throttled; the limits themselves are covered by the PostgreSQL tests.
const limits = { mutateUser: 10_000, lookupUser: 10_000, lookupIp: 10_000, lookupFailUser: 10_000, lookupFailIp: 10_000, requestUser: 10_000, instagramStart: 10_000, safetyUser: 10_000 };
const texter = { name: 'e2e-capture', configured: true, send: async (to: string, code: string) => { outbox.push({ to, subject: 'text', text: `Your Olora verification code is ${code}` }); } };
// The real picture worker, switched on by the one journey that uses it: the others see an installation without photo checks.
let seeingOn = false, autoOn = false; const eyes = new LocalVision(), seeing: Vision = { get configured() { return seeingOn; }, live: (f, o) => eyes.live(f, o), document: async (f, b, s, t, p) => { const r = await eyes.document(f, b, s, t, p); return autoOn ? { ...r, text: r.text.replace(/UTO/g, 'KGZ') } : r; }, /* the specimen is from a country that does not exist */ prepare: (f, h) => eyes.prepare(f, h), chip: (a, b) => eyes.chip(a, b) };
const trust = buildTrust(pool, { vision: seeing, idv: { fingerprintKey: Buffer.alloc(32, 6), providers: {}, indiaAssessed: false }, contactKeys: parseMatchKeys(undefined, false).keys, mailer, texter, telegram: noTelegram, evidenceKey: Buffer.alloc(32, 5), identityManualReview: true, requireVerifiedContact: true, requireAccountSetup: process.env.E2E_REQUIRE_SETUP === '1', webPusher: webPushFromEnv(process.env) }, { connections, safety, intro, search });
const auth = new AuthService(pool, { oauthVerifier: async (tok: string) => { const who = /^google-([a-z]+)-/.exec(tok)?.[1]; return who ? { subject: `e2e-${who}`, email: `${who}@google.test`, emailVerified: true, displayName: `${who[0]!.toUpperCase()}${who.slice(1)} Google`, viaGoogle: true } : null; } /* stand-in for Google */ }), accountSecurity = new AccountSecurityService(pool, mailer, auth);
// "localhost" is the one host browsers allow passkeys on without https.
const security = { security: accountSecurity, passkeys: new PasskeyService(accountSecurity, auth, { rpId: 'localhost', origins: [`http://localhost:${port}`] }) };
const strengthSvc = new StrengthService(pool);
const app = buildApp({ service: intro, auth, search, security, social: { policy: new PolicyService(pool), inbox: new InboxService(pool), strength: strengthSvc, tree: new TreeService(pool, strengthSvc), usernames: new UsernameService(pool), instagram: new InstagramService(pool, { provider: null }), connections,
  profile: new ProfileService(pool), safety, account: new AccountService(pool), intro, search, limits, trust, limiter },
  authRateLimit: { max: 10_000, timeWindow: '1 minute' }, searchRateLimit: { max: 10_000, timeWindow: '1 minute' }, corsOrigins: [`http://localhost:${port}`, ...(process.env.E2E_EXTRA_ORIGINS ?? '').split(',').filter(Boolean)], sessionCookie: parseCookieMode(process.env.SESSION_COOKIE) ?? 'off' });
await app.ready();
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

http.createServer((req, res) => {
  const chunks: Buffer[] = []; req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => void (async () => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/__test/mail') {
      const m = [...outbox].reverse().find((x) => x.to === u.searchParams.get('to'));
      res.writeHead(m ? 200 : 404, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ code: m ? /\b(\d{6})\b/.exec(m.text)?.[1] : null }));
    }
    if (u.pathname === '/__test/unconfirm') { // an account from before email codes existed has no confirmed address
      await pool.query('DELETE FROM contact_verifications WHERE channel = $2 AND user_id IN (SELECT id FROM users WHERE lower(email) = lower($1))', [u.searchParams.get('email'), 'email']);
      res.writeHead(204); return res.end();
    }
    if (u.pathname === '/__test/nopassword') { // a Google-style account has no password yet
      await pool.query('DELETE FROM user_credentials WHERE user_id IN (SELECT id FROM users WHERE lower(email) = lower($1))', [u.searchParams.get('email')]);
      res.writeHead(204); return res.end();
    }
    if (u.pathname === '/__test/seeing') { seeingOn = u.searchParams.get('on') === '1'; autoOn = u.searchParams.get('auto') === '1'; (trust.checks as unknown as { auto: string }).auto = autoOn ? 'on' : 'off'; if (autoOn) await pool.query('DELETE FROM document_prints'); res.writeHead(204); return res.end(); }
    if (u.pathname === '/__test/setup') { trust.capabilities.requireAccountSetup = u.searchParams.get('on') === '1'; res.writeHead(204); return res.end(); } // the required steps after sign-in, switched on for one journey
    if (u.pathname === '/healthz' || u.pathname.startsWith('/v1/')) {
      const headers: Record<string, string> = {};
      for (const h of ['authorization', 'content-type', 'idempotency-key', 'origin', 'cookie', 'x-csrf']) { const v = req.headers[h]; if (typeof v === 'string') headers[h] = v; }
      const r = await app.inject({ method: req.method as 'GET', url: req.url!, headers, payload: chunks.length ? Buffer.concat(chunks) : undefined });
      res.writeHead(r.statusCode, r.headers as http.OutgoingHttpHeaders); return res.end(r.rawPayload);
    }
    if (u.pathname.startsWith('/@')) { // the website's own function (api/invite.js), as Vercel runs it
      const out = await handleInvite(new Request(`http://localhost:${port}${req.url}`), `http://localhost:${port}`);
      res.writeHead(out.status, Object.fromEntries(out.headers)); return res.end(await out.text());
    }
    const p = u.pathname === '/' ? '/index.html' : normalize(u.pathname).replace(/^(\.\.[/\\])+/, ''); const f = join(webDir, p);
    if (!f.startsWith(webDir) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f));
  })().catch(() => { res.writeHead(500); res.end(); }));
}).listen(port, '127.0.0.1', () => { console.log('e2e server ready'); });
