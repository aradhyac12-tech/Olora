// HTTP for email codes, passwords and passkeys. Same order of defence as the other route tables: session -> rate limit -> Zod -> service.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { STATUS, type ApiCode } from '../server/status.ts';
import type { LimiterPort } from '../social/rateLimit.ts';
import type { AccountSecurityService } from './security.ts';
import type { PasskeyService } from './passkeys.ts';
import type { Session } from './service.ts';

export interface SecurityDeps { security: AccountSecurityService; passkeys: PasskeyService }
/** Reachable without a session. Everything else here needs one. */
export const SECURITY_PUBLIC = ['/v1/auth/options', '/v1/auth/signup/start', '/v1/auth/signup/verify', '/v1/auth/code/resend', '/v1/auth/password/forgot', '/v1/auth/password/reset',
  '/v1/auth/passkey/options', '/v1/auth/passkey/verify'];

const text = (max: number) => z.string().max(max);
const Signup = z.object({ email: text(254), password: text(128), displayName: text(100) }).strict();
const Code = z.object({ ticket: text(64), code: text(12) }).strict();
const Ticket = z.object({ ticket: text(64) }).strict();
const Email = z.object({ email: text(254) }).strict();
const Reset = z.object({ ticket: text(64), code: text(12), password: text(128) }).strict();
const Change = z.object({ currentPassword: text(128), newPassword: text(128) }).strict();
const Reauth = z.object({ password: text(128).optional(), googleToken: text(8192).optional() }).strict();
// The browser's answer is checked field by field by the WebAuthn library; here only its size and shape are bounded.
const Answer = z.record(z.unknown());
const Add = z.object({ ticket: text(64), response: Answer, name: text(60).optional() }).strict();
const SignIn = z.object({ ticket: text(64), response: Answer }).strict();
const Empty = z.object({}).strict();
const HOUR = 3_600_000, QUARTER = 900_000;
type Result = { ok: true; value: unknown } | { ok: false; code: string };

export function registerSecurityRoutes(r: FastifyInstance, d: SecurityDeps & { limiter?: LimiterPort; perMinute: { max: number; timeWindow: number | string } }): void {
  const { security, passkeys, limiter } = d;
  const err = (reply: FastifyReply, code: string) => reply.code(STATUS[code as ApiCode] ?? 500).send({ error: { code } });
  const session = (v: Session) => ({ token: v.token, userId: v.userId, expiresAt: v.expiresAt });

  function post<T>(path: string, schema: z.ZodType<T>, o: { by: 'ip' | 'user'; max: number; windowMs: number; status?: number }, run: (body: T, req: FastifyRequest) => Promise<Result>, shape: (v: never) => unknown = (v) => v): void {
    r.post(path, { bodyLimit: 32 * 1024, ...(o.by === 'ip' ? { config: { rateLimit: d.perMinute } } : {}) }, async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      const who = o.by === 'ip' ? req.ip : req.userId!;
      if (limiter && !(await limiter.hit(`${path}:${who}`, o.max, o.windowMs)).ok) return err(reply, 'RATE_LIMITED');
      const body = schema.safeParse(req.body ?? {});
      if (!body.success) return err(reply, 'INVALID_INPUT');
      const out = await run(body.data, req);
      return out.ok ? reply.code(o.status ?? 200).send(shape(out.value as never)) : err(reply, out.code);
    });
  }

  r.get('/v1/auth/options', async (_req, reply) => reply.header('Cache-Control', 'no-store').send({
    emailCodes: security.emailCodes, passwordSignup: security.signupOpen, passkeys: passkeys.config ? { rpId: passkeys.config.rpId } : null,
    // A photo, headline and place are optional so a new member can start finding people at once. REQUIRE_COMPLETE_PROFILE=1 makes them mandatory again.
    profileRequired: (process.env.REQUIRE_COMPLETE_PROFILE ?? '0') === '1',
  }));
  post('/v1/auth/signup/start', Signup, { by: 'ip', max: 20, windowMs: HOUR, status: 202 }, (b) => security.startSignup(b));
  post('/v1/auth/signup/verify', Code, { by: 'ip', max: 40, windowMs: QUARTER, status: 201 }, (b) => security.finishSignup(b.ticket, b.code), session);
  post('/v1/auth/code/resend', Ticket, { by: 'ip', max: 20, windowMs: HOUR, status: 202 }, (b) => security.resend(b.ticket));
  post('/v1/auth/password/forgot', Email, { by: 'ip', max: 20, windowMs: HOUR, status: 202 }, (b) => security.startReset(b.email));
  post('/v1/auth/password/reset', Reset, { by: 'ip', max: 40, windowMs: QUARTER }, (b) => security.finishReset(b.ticket, b.code, b.password), session);
  post('/v1/auth/passkey/options', Empty, { by: 'ip', max: 60, windowMs: QUARTER }, () => passkeys.signInOptions());
  post('/v1/auth/passkey/verify', SignIn, { by: 'ip', max: 60, windowMs: QUARTER }, (b) => passkeys.signIn(b.ticket, b.response), session);

  r.get('/v1/account/security', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const out = await passkeys.methods(req.userId!);
    return out.ok ? reply.send({ security: out.value }) : err(reply, out.code);
  });
  post('/v1/account/password', Change, { by: 'user', max: 10, windowMs: HOUR }, (b, req) => security.changePassword(req.userId!, req.token!, b.currentPassword, b.newPassword));
  post('/v1/account/passkeys/options', Reauth, { by: 'user', max: 20, windowMs: HOUR }, (b, req) => passkeys.addOptions(req.userId!, req.token!, b.password, b.googleToken));
  post('/v1/account/passkeys', Add, { by: 'user', max: 20, windowMs: HOUR, status: 201 }, (b, req) => passkeys.add(req.userId!, b.ticket, b.response, b.name ?? ''));
  r.delete('/v1/account/passkeys/:id', async (req, reply) => {
    if (limiter && !(await limiter.hit(`passkey.remove:${req.userId}`, 30, HOUR)).ok) return err(reply, 'RATE_LIMITED');
    const out = await passkeys.remove(req.userId!, (req.params as { id: string }).id);
    return out.ok ? reply.send(out.value) : err(reply, out.code);
  });
}
