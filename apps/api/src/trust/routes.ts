// Slice 5.3 route table. Same order of defence as social/routes.ts: session (and restriction gate) -> rate limit -> Zod -> service (authorisation + transaction).
// Authorisation for staff, administrator and reviewer actions lives in the services and is re-checked on every call.
import { documentChoices } from './checks/documents.ts';
import { buildClaims, claimSummary, type ClaimParts } from './overview.ts';
import type { z } from 'zod';
import * as S from '../contracts/trust.ts';
import { idemKeySchema, IdParams } from '../contracts/index.ts';
import { fail, fromOut, parse, NO_STORE, type Route, type RouteRequest, type RouteResponse } from '../social/routes.ts';
import { ok as okOut, fail as failOut } from '../social/db.ts';
import type { Out } from '../social/db.ts';
import { isUuid } from '../social/db.ts';
import type { ContactService } from './contact.ts';
import type { IdentityService } from './identity.ts';
import type { TrustService } from './overview.ts';
import type { TapService } from '../tap/service.ts';
import type { IdentityVerificationService } from './idv/service.ts';
import type { ReportService } from '../moderation/reports.ts';
import type { ModerationService } from '../moderation/review.ts';
import type { DiscoveryService } from '../discovery/service.ts';
import type { FindingService } from '../discovery/finding.ts';
import type { OpportunityService } from '../discovery/opportunities.ts';
import type { InviteService } from '../growth/invites.ts';
import type { OffnetService } from '../growth/offnet.ts';
import type { CommunityService } from '../growth/communities.ts';
import type { AnalyticsService, OnboardingService, OutcomeService } from '../growth/insights.ts';
import type { Gate } from '../moderation/gate.ts';
import type { AdminMembersService } from '../admin/members.ts';
import type { AppReleaseService } from '../admin/appRelease.ts';
import type { PushService } from '../push/service.ts';
import type { OwnContactService } from '../admin/contacts.ts';
import type { TgUpdate } from './telegram.ts';
import * as DS from '../contracts/directory.ts';
import { timingSafeEqual } from 'node:crypto';

export interface TrustDeps {
  contact: ContactService; identity: IdentityService; directory: import('../directory/service.ts').DirectoryService; trust: TrustService; reports: ReportService; moderation: ModerationService;
  discovery: DiscoveryService; finding: FindingService; opportunities: OpportunityService; invites: InviteService; offnet: OffnetService; communities: CommunityService; onboarding: OnboardingService; outcomes: OutcomeService; analytics: AnalyticsService;
  gate: Gate; checks: import('./checks/service.ts').ChecksService; feedback: import('../admin/feedback.ts').FeedbackService; problems: import('../admin/problems.ts').ProblemService; tap: TapService; idv: IdentityVerificationService;
  members: AdminMembersService; releases: AppReleaseService; phone: OwnContactService; push?: PushService; email?: import("../email/service.ts").EmailDispatchService;
  capabilities: { emailDelivery: boolean; phoneDelivery: boolean; telegramSecret: string; identityReview: 'manual' | 'provider' | 'unavailable'; requireVerifiedContact: boolean; requireAccountSetup: boolean };
}
export interface Guards {
  hit(key: string, max: number, windowMs: number): Promise<RouteResponse | null>;
  lookupGate(r: RouteRequest): Promise<RouteResponse | null>;
  lookupFailed(r: RouteRequest): Promise<unknown>;
  mutate(r: RouteRequest): Promise<RouteResponse | null>;
}

const MIN = 60_000, HOUR = 60 * MIN;
type Method = Route['method'];

export function trustRoutes(d: TrustDeps, g: Guards): Route[] {
  const routes: Route[] = [];
  const respond = <T>(o: Out<T>, key: string, status = 200): RouteResponse => fromOut(o, status, (v) => ({ [key]: v }));

  /** A read: per-user ceiling, no body. */
  const get = <T>(path: string, key: string, run: (r: RouteRequest) => Promise<Out<T>>, tight?: [name: string, max: number, windowMs: number]) => routes.push({ method: 'GET', path, async handle(r) {
    const limited = (await g.hit(`read:${r.userId}`, 240, MIN)) ?? (tight ? await g.hit(`${tight[0]}:${r.userId}`, tight[1], tight[2]) : null); if (limited) return limited;
    return respond(await run(r), key);
  } });

  /** A write: ceilings, then the body schema, then the service. `limits` adds tighter per-route ceilings (per user AND per IP). */
  const write = <Sch extends z.ZodTypeAny, T>(method: Method, path: string, schema: Sch, key: string, run: (r: RouteRequest, body: z.infer<Sch>, id: string) => Promise<Out<T>>,
    o: { status?: number; limit?: [name: string, perUser: number, windowMs: number]; lookup?: boolean; bodyLimit?: number; atOnce?: Route['atOnce'] } = {}) => routes.push({ method, path, ...(o.bodyLimit ? { bodyLimit: o.bodyLimit } : {}), ...(o.atOnce ? { atOnce: o.atOnce } : {}), async handle(r) {
    const limited = (await g.mutate(r))
      ?? (o.limit ? (await g.hit(`${o.limit[0]}:${r.userId}`, o.limit[1], o.limit[2])) ?? (await g.hit(`${o.limit[0]}ip:${r.ip}`, o.limit[1] * 5, o.limit[2])) : null)
      ?? (o.lookup ? await g.lookupGate(r) : null);
    if (limited) return limited;
    let id = '';
    if (path.includes(':id')) { const p = IdParams.safeParse(r.params); if (!p.success) return fail('NOT_FOUND'); id = p.data.id; }
    const b = parse(schema, r.body); if (!b.ok) return b.res;
    const out = await run(r, b.data, id);
    if (o.lookup && !out.ok && out.code === 'NOT_FOUND') await g.lookupFailed(r);
    return respond(out, key, o.status ?? 200);
  } });
  const idem = (r: RouteRequest): string | null => (idemKeySchema.safeParse(r.idempotencyKey).success ? r.idempotencyKey : null);
  const badKey: Out<never> = { ok: false, code: 'INVALID_INPUT' };
  const pid = (r: RouteRequest) => r.params.id ?? '';
  const wrapOk = async <T>(v: Promise<T>): Promise<Out<T>> => ({ ok: true, value: await v });

  // ---------------------------------------------------------------- Identity verification (legal name, date of birth, 18+). The client can never send "verified".
  get('/v1/idv/me', 'idv', (r) => d.idv.get(r.userId), ['idvread', 60, MIN]);
  write('POST', '/v1/idv/attempts', S.IdvSubmitBody, 'idv', (r, b) => d.idv.submit(r.userId, b as never), { limit: ['idvsubmit', 6, HOUR] });
  write('POST', '/v1/idv/attempts/:id/cancel', S.Empty, 'idv', (r, _b, id) => d.idv.cancel(r.userId, id), { limit: ['idvcancel', 20, HOUR] });
  write('POST', '/v1/idv/reverify', S.Empty, 'idv', (r) => d.idv.reverify(r.userId), { limit: ['idvre', 5, HOUR] });
  write('POST', '/v1/idv/revoke', S.Empty, 'idv', (r) => d.idv.revoke(r.userId), { limit: ['idvrevoke', 5, HOUR] });

  // The provider posts its SIGNED result here. No session: the Ed25519 signature, freshness, one-time nonce and the attempt's secret state are the credential.
  routes.push({ method: 'POST', path: '/v1/idv/callback', public: true, async handle(r) {
    const limited = await g.hit(`idvcb:${r.ip}`, 120, MIN); if (limited) return limited;
    const out = await d.idv.callback(r.body ?? {});
    return out.ok ? { status: 200, body: { ok: true } } : { status: out.code === 'NOT_FOUND' ? 404 : 400, body: { error: { code: out.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'INVALID_INPUT' } } };
  } });

  // The unsubscribe link in an email, and the one-click button mail apps show. No session: the key in the address is the permission, and all it can do is switch optional email off.
  if (d.email) routes.push({ method: 'POST', path: '/v1/email/unsubscribe/:key', public: true, async handle(r) {
    const limited = await g.hit(`unsub:${r.ip}`, 60, MIN); if (limited) return limited;
    await d.email!.unsubscribe(String(r.params.key ?? '')); return { status: 200, body: { ok: true } };
  } });
  // Resend posts delivery reports here (Resend > Webhooks: delivered, bounced, complained).
  if (d.email?.webhookReady) routes.push({ method: 'POST', path: '/v1/email/events', public: true, async handle(r) {
    const limited = await g.hit(`mailev:${r.ip}`, 600, MIN); if (limited) return limited;
    const good = await d.email!.report({ id: r.headers['svix-id'] ?? '', timestamp: r.headers['svix-timestamp'] ?? '', signature: r.headers['svix-signature'] ?? '' }, r.rawBody ?? '');
    return good ? { status: 200, body: { ok: true } } : { status: 400, body: { error: { code: 'INVALID_INPUT' } } };
  } });

  // Didit posts here (Console > Webhooks). Authenticated by X-Signature-V2; the decision itself is then fetched from Didit.
  routes.push({ method: 'POST', path: '/v1/idv/didit', public: true, async handle(r) {
    const limited = await g.hit(`idvdd:${r.ip}`, 120, MIN); if (limited) return limited;
    const out = await d.idv.diditWebhook(r.headers as never, r.body ?? {});
    return out.ok ? { status: 200, body: { ok: true } } : { status: out.code === 'INTERNAL' ? 503 : out.code === 'NOT_FOUND' ? 404 : 400, body: { error: { code: out.code === 'INTERNAL' ? 'RETRY' : out.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'INVALID_INPUT' } } };
  } });

  // ---------------------------------------------------------------- OLOra Tap (in-person exchange; nothing connects until both confirm)
  const tap = d.tap;
  write('POST', '/v1/tap/sessions', S.TapStartBody, 'start', (r, b) => tap.start(r.userId, b.via), { status: 201, limit: ['tapstart', 12, 10 * MIN] });
  write('POST', '/v1/tap/redeem', S.TapRedeemBody, 'tap', (r, b) => tap.redeem(r.userId, b.token), { limit: ['tapredeem', 20, 10 * MIN] });
  get('/v1/tap/sessions/:id', 'tap', (r) => tap.get(r.userId, pid(r)), ['tapread', 90, MIN]);
  write('POST', '/v1/tap/sessions/:id/confirm', S.Empty, 'tap', (r, _b, id) => tap.confirm(r.userId, id), { limit: ['tapconfirm', 30, 10 * MIN] });
  write('POST', '/v1/tap/sessions/:id/reject', S.Empty, 'tap', (r, _b, id) => tap.reject(r.userId, id), { limit: ['tapreject', 30, 10 * MIN] });
  write('POST', '/v1/tap/sessions/:id/cancel', S.Empty, 'tap', (r, _b, id) => tap.cancel(r.userId, id), { limit: ['tapcancel', 30, 10 * MIN] });

  // ---------------------------------------------------------------- Trust Center
  // AVAILABLE = configuration validated at start-up (trust/config.ts refuses a partial Telegram setup, so MISCONFIGURED cannot occur at run time).
  // It does NOT prove that the webhook is registered with Telegram or that a text can be delivered.
  // Explicit allow-list: never spread d.capabilities, it carries the Telegram webhook secret (leaked to every member before Gate 4-6).
  get('/v1/capabilities', 'capabilities', async () => ({ ok: true, value: { emailDelivery: d.capabilities.emailDelivery, phoneDelivery: d.capabilities.phoneDelivery, identityReview: d.capabilities.identityReview, requireVerifiedContact: d.capabilities.requireVerifiedContact, requireAccountSetup: d.capabilities.requireAccountSetup, phoneVerification: d.capabilities.phoneDelivery === true || d.capabilities.telegramSecret !== '', phoneMethods: { sms: d.capabilities.phoneDelivery === true ? 'AVAILABLE' : 'UNAVAILABLE', telegram: d.capabilities.telegramSecret !== '' ? 'AVAILABLE' : 'UNAVAILABLE' }, inviteChannels: ['link'] } }));
  get('/v1/trust', 'trust', async (r) => {
    const [contact, identity, community, privacy, access] = await Promise.all([
      d.contact.status(r.userId), d.identity.get(r.userId), d.trust.community(r.userId), d.trust.privacy(r.userId), d.trust.access(r.userId)]);
    for (const o of [contact, identity, community, privacy, access]) if (!o.ok) return o;
    const v = <T>(o: Out<T>) => (o as { ok: true; value: T }).value;
    const sig = await d.idv.signals(r.userId), phone = await d.phone.get(r.userId);  // optional parts: a failure here leaves them out, never the whole page
    const c = v(contact), pv = v(privacy);
    const claims = buildClaims({ contact: c, phone: phone.ok ? { verified: phone.value.verified, deliveryAvailable: phone.value.deliveryAvailable || phone.value.telegramAvailable, hasNumber: phone.value.phone !== null } : null,
      identity: v(identity), idvSignals: sig.ok ? sig.value : null, community: v(community), privacy: pv });
    return { ok: true, value: { contact: c, identity: v(identity), community: v(community), privacy: pv, access: v(access), claims, summary: claimSummary(claims) } };
  });
  get('/v1/trust/history', 'history', (r) => d.trust.history(r.userId));
  write('PUT', '/v1/trust/privacy', S.TrustPrivacyBody, 'privacy', (r, b) => d.trust.setPrivacy(r.userId, b));
  write('POST', '/v1/contact/code', S.Empty, 'code', (r) => d.contact.requestCode(r.userId), { status: 201, limit: ['otpsend', 5, HOUR] });
  write('POST', '/v1/contact/verify', S.CodeBody, 'contact', async (r, b) => { const out = await d.contact.verify(r.userId, b.code); if (out.ok) await d.finding.ensureTokens([r.userId]).catch(() => undefined); return out; }, { limit: ['otpcheck', 15, HOUR] });

  write('POST', '/v1/identity/request', S.Empty, 'identity', (r) => d.identity.request(r.userId), { limit: ['idreq', 5, HOUR] });
  write('POST', '/v1/identity/withdraw', S.Empty, 'identity', (r) => d.identity.withdraw(r.userId));
  write('POST', '/v1/identity/resubmit', S.Empty, 'identity', (r) => d.identity.resubmit(r.userId));
  get('/v1/review/identity', 'queue', (r) => d.identity.queue(r.userId));
  write('POST', '/v1/review/identity/:id/claim', S.Empty, 'identity', (r, _b, id) => d.identity.claim(r.userId, id));
  write('POST', '/v1/review/identity/:id/decision', S.IdentityDecisionBody, 'identity', (r, b, id) => d.identity.decide(r.userId, id, b));
  get('/v1/review/identity/:id/evidence', 'evidence', (r) => d.identity.evidence(r.userId, pid(r)));

  // ---------------------------------------------------------------- the member's own contact number
  get('/v1/contact/phone', 'contact', (r) => d.phone.get(r.userId));
  write('POST', '/v1/contact/phone/code', S.Empty, 'code', (r) => d.phone.requestCode(r.userId), { status: 201, limit: ['phonesend', 5, HOUR] });
  write('POST', '/v1/contact/phone/telegram', S.Empty, 'telegram', (r) => d.phone.telegramLink(r.userId), { status: 201, limit: ['phonetg', 8, HOUR] });
  // Telegram posts here. No session: the shared secret header is the credential. Always answers 200 so Telegram does not retry.
  if (d.capabilities.telegramSecret) routes.push({ method: 'POST', path: '/v1/telegram/webhook', public: true, async handle(r) {
    const limited = await g.hit(`tgwebhook:${r.ip}`, 600, MIN); if (limited) return limited;
    const got = r.headers['x-telegram-bot-api-secret-token'] ?? '', want = d.capabilities.telegramSecret;
    if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return { status: 401, body: { error: { code: 'UNAUTHENTICATED' } } };
    const { confirmed, reply } = await d.phone.onTelegramUpdate((r.body ?? {}) as TgUpdate);
    if (confirmed) await d.finding.ensureTokens([confirmed]).catch(() => undefined); // same as the SMS route: a newly confirmed number gets its matching token (only if the member opted in)
    return { status: 200, body: reply ?? { ok: true } };
  } });
  write('POST', '/v1/contact/phone/verify', S.CodeBody, 'contact', async (r, b) => { const out = await d.phone.verify(r.userId, b.code); if (out.ok) await d.finding.ensureTokens([r.userId]).catch(() => undefined); return out; }, { limit: ['phonecheck', 15, HOUR] });
  get('/v1/account/setup', 'setup', (r) => d.phone.setup(r.userId, { mail: d.capabilities.emailDelivery, enforce: d.capabilities.requireAccountSetup }));
  write('POST', '/v1/account/password/code', S.Empty, 'code', (r) => d.phone.passwordCode(r.userId), { status: 201, limit: ['pwcode', 5, HOUR] });
  write('POST', '/v1/account/password/add', S.PasswordAddBody, 'setup', (r, b) => d.phone.addPassword(r.userId, b.code, b.password, { mail: d.capabilities.emailDelivery, enforce: d.capabilities.requireAccountSetup }), { limit: ['pwadd', 10, HOUR] });
  write('POST', '/v1/admin/app/ticket', S.ReleaseTicketBody, 'result', (r, b) => d.releases.ticket(r.userId, b.build), { limit: ['apkticket', 20, HOUR] });
  write('POST', '/v1/admin/app/publish', S.ReleasePublishBody, 'result', (r, b) => d.releases.publish(r.userId, b), { limit: ['apkpub', 20, HOUR] });
  get('/v1/admin/app/releases', 'result', (r) => d.releases.list(r.userId));
  // Public: the website and apps ask which app file is newest. Nothing here is private (a version, a size and the public file address).
  routes.push({ method: 'GET', path: '/v1/app/release', public: true, async handle(r) {
    const limited = await g.hit(`apprel:${r.ip}`, 60, MIN); if (limited) return limited;
    return respond(await d.releases.latest(), 'result');
  } });
  // APKForge calls this when a build of the main branch is ready. No password: the signature inside the file is the proof (admin/apkFile.ts).
  routes.push({ method: 'POST', path: '/v1/app/apkforge', public: true, async handle(r) {
    const limited = await g.hit(`apkforge:${r.ip}`, 20, HOUR); if (limited) return limited; const url = (r.body as { url?: unknown } | null)?.url;
    return typeof url === 'string' && url.length < 2500 ? respond(await d.releases.fromForge(url), 'result') : { status: 400, body: { error: { code: 'INVALID_INPUT' } } };
  } });
  // A stable download link: sends the browser to the newest app file the administrator uploaded.
  routes.push({ method: 'GET', path: '/v1/app/download', public: true, async handle(r) {
    const limited = await g.hit(`appdl:${r.ip}`, 30, MIN); if (limited) return limited;
    const out = await d.releases.latest();
    if (!out.ok || !out.value.release) return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'No app file has been published yet.' } } };
    return { status: 302, headers: { Location: out.value.release.url, 'Cache-Control': 'no-store' } };
  } });
  if (d.push) { const push = d.push; // phone push: an installed app registers or removes its own delivery address
    write('PUT', '/v1/devices/push', S.PushTokenBody, 'push', (r, b) => push.register(r.userId, b.token), { limit: ['pushreg', 30, HOUR] });
    write('PUT', '/v1/devices/web-push', S.WebPushBody, 'push', (r, b) => push.registerWeb(r.userId, b), { limit: ['webpushreg', 30, HOUR] });
    write('POST', '/v1/devices/web-push/remove', S.WebPushRemoveBody, 'push', (r, b) => push.unregisterWeb(r.userId, b.endpoint), { limit: ['webpushrm', 30, HOUR] });
    get('/v1/devices/web-push/key', 'result', async () => (push.webKey ? okOut({ publicKey: push.webKey }) : failOut<{ publicKey: string }>('NOT_FOUND')));
    write('POST', '/v1/devices/push/remove', S.PushTokenBody, 'push', (r, b) => push.unregister(r.userId, b.token), { limit: ['pushrm', 30, HOUR] });
    get('/v1/devices/push/status', 'result', (r) => push.status(r.userId));
    write('POST', '/v1/devices/push/test', S.Empty, 'result', (r) => push.test(r.userId), { limit: ['pushtest', 6, HOUR] });
  }
  write('PUT', '/v1/contact/phone', S.PhoneBody, 'contact', (r, b) => d.phone.set(r.userId, b.phone), { limit: ['phone', 20, HOUR] });

  // ---------------------------------------------------------------- administrators: members (searched by POST so that nothing typed appears in an address or a log)
  write('POST', '/v1/admin/members/search', S.MemberSearchBody, 'result', (r, b) => d.members.search(r.userId, b), { limit: ['adminsearch', 120, 10 * MIN] });
  get('/v1/admin/members/:id', 'member', (r) => d.members.detail(r.userId, pid(r)));
  write('POST', '/v1/admin/members/:id/block', S.BlockMemberBody, 'member', (r, b, id) => d.members.block(r.userId, id, b), { limit: ['adminblock', 60, HOUR] });
  write('POST', '/v1/admin/members/:id/role', S.MemberRoleBody, 'member', (r, b, id) => d.members.setRole(r.userId, id, b.role, b.on), { limit: ['adminrole', 30, HOUR] });
  write('POST', '/v1/admin/members/:id/unblock', S.LiftBody, 'member', (r, b, id) => d.members.unblock(r.userId, id, b.reason), { limit: ['adminblock', 60, HOUR] });

  // ---------------------------------------------------------------- university directory (local data only) and the universities a person lists
  routes.push({ method: 'GET', path: '/v1/directory/countries', async handle(r) {
    const limited = await g.hit(`read:${r.userId}`, 240, MIN); if (limited) return limited;
    const o = await d.directory.countries(); return o.ok ? fromOut(o, 200, (v) => v) : respond(o, 'x'); } });
  routes.push({ method: 'GET', path: '/v1/directory/universities', async handle(r) {
    const limited = await g.hit(`read:${r.userId}`, 240, MIN); if (limited) return limited;
    const q = parse(DS.DirSearchQuery, r.query); if (!q.ok) return q.res;
    const o = await d.directory.search({ country: q.data.country, q: q.data.q ?? '', ...(q.data.after ? { after: q.data.after } : {}), ...(q.data.limit ? { limit: q.data.limit } : {}) });
    return o.ok ? fromOut(o, 200, (v) => v) : respond(o, 'x'); } });
  write('POST', '/v1/directory/submissions', DS.DirSubmitBody, 'submission', (r, b) => d.directory.submit(r.userId, b), { status: 201, limit: ['dirsubmit', 5, HOUR] });
  get('/v1/admin/directory/submissions', 'submissions', async (r) => { const o = await d.directory.submissions(r.userId); return o.ok ? okOut(o.value.submissions) : o; });
  write('POST', '/v1/admin/directory/submissions/:id/decision', DS.DirDecisionBody, 'decision', (r, b, id) => d.directory.decideSubmission(r.userId, id, b.approve));
  get('/v1/me/universities', 'universities', async (r) => { const o = await d.directory.mine(r.userId); return o.ok ? okOut(o.value.universities) : o; });
  write('POST', '/v1/me/universities', DS.ProfileUniBody, 'university', (r, b) => d.directory.add(r.userId, b), { status: 201 });
  write('PUT', '/v1/me/universities/:id', DS.ProfileUniBody, 'university', (r, b, id) => d.directory.update(r.userId, id, b));
  routes.push({ method: 'DELETE', path: '/v1/me/universities/:id', async handle(r) {
    const limited = await g.mutate(r); if (limited) return limited;
    const p = IdParams.safeParse(r.params); if (!p.success) return fail('NOT_FOUND');
    return respond(await d.directory.remove(r.userId, p.data.id), 'university'); } });

  // ---------------------------------------------------------------- photo, age and document checks. Pictures arrive as JSON (no public address ever exists for them) and every answer is no-store.
  const bytes = (s: string): Buffer => Buffer.from(s, 'base64'), DAY = 24 * HOUR;
  get('/v1/checks', 'checks', (r) => d.checks.get(r.userId));
  get('/v1/checks/documents', 'documents', async () => ({ ok: true as const, value: documentChoices() }));
  write('POST', '/v1/checks/live', S.LiveStartBody, 'live', (r, b) => d.checks.startLive(r.userId, b.purpose), { status: 201, limit: ['live', 12, DAY] });
  write('POST', '/v1/checks/live/:id/frame', S.LiveFrameBody, 'live', (r, b, id) => d.checks.frame(r.userId, id, b.n, bytes(b.image), b.virtualCamera === true), { bodyLimit: 380 * 1024, limit: ['liveframe', 90, DAY] });
  write('POST', '/v1/checks/live/:id/cancel', S.Empty, 'live', (r, _b, id) => d.checks.cancelLive(r.userId, id));
  write('POST', '/v1/checks/photo/review', S.PhotoReviewBody, 'review', (r, b) => d.checks.askPhotoReview(r.userId, b.note ?? null), { status: 201, limit: ['photoreview', 3, DAY] });
  // A picture from the gallery goes through here and comes back as one plain JPEG with a sealed note that says so. A camera picture is announced first and named by its SHA-256 the moment it is taken.
  write('POST', '/v1/checks/document/import', S.PictureImportBody, 'picture', (r, b) => d.checks.importPicture(r.userId, b.side, bytes(b.file), { turns: b.turns ?? 0, cut: b.cut ?? null }), { bodyLimit: 10_800_000, atOnce: { most: 4, busy: { status: 200, body: { picture: { problem: 'busy' } } } }, limit: ['docimport', 40, DAY] });
  write('POST', '/v1/checks/document/camera', S.CameraOpenBody, 'camera', async (r, b) => d.checks.openCamera(r.userId, b.side), { limit: ['doccamera', 60, DAY] });
  write('POST', '/v1/checks/document/camera/taken', S.CameraTakenBody, 'camera', async (r, b) => d.checks.cameraTook(r.userId, b.side, b.ticket, b.sha256), { limit: ['doctaken', 60, DAY] });
  write('POST', '/v1/checks/document', S.DocumentBody, 'document', (r, b) => d.checks.submitDocument(r.userId, { docType: b.docType, country: b.country, front: bytes(b.front), back: b.back ? bytes(b.back) : null, legalName: b.legalName ?? null, appeal: b.appeal ?? null, frontProof: b.frontProof, backProof: b.backProof, tilts: (b.tilts ?? []).map(bytes) }), { status: 201, bodyLimit: 5_200_000, limit: ['document', 6, DAY] });
  write('POST', '/v1/checks/document/again', S.DocumentAgainBody, 'document', (r, b) => d.checks.againDocument(r.userId, b.front ? bytes(b.front) : null, b.back ? bytes(b.back) : null, (b.tilts ?? []).map(bytes), { frontProof: b.frontProof, backProof: b.backProof }), { bodyLimit: 5_200_000, limit: ['document', 6, DAY] });
  write('POST', '/v1/checks/chip/start', S.Empty, 'chip', (r) => d.checks.startChip(r.userId), { limit: ['chipstart', 30, DAY] });
  write('POST', '/v1/checks/chip', S.ChipBody, 'chip', (r, b) => d.checks.submitChip(r.userId, { sod: bytes(b.sod), dg1: bytes(b.dg1), dg2: bytes(b.dg2), dg14: b.dg14 ? bytes(b.dg14) : null, dg15: b.dg15 ? bytes(b.dg15) : null, answer: b.answer ? bytes(b.answer) : null }), { bodyLimit: 320 * 1024, limit: ['chip', 10, DAY] });
  get('/v1/admin/chip-list', 'list', (r) => d.checks.trustList(r.userId));
  write('POST', '/v1/admin/chip-list', S.TrustListBody, 'list', (r, b) => d.checks.loadTrustList(r.userId, bytes(b.file)), { bodyLimit: 6_800_000, limit: ['chiplist', 10, DAY] });
  write('POST', '/v1/admin/chip-update', S.Empty, 'list', (r) => d.checks.updateListsNow(r.userId), { status: 202, limit: ['chipupdate', 10, DAY] });
  write('POST', '/v1/checks/document/cancel', S.Empty, 'document', (r) => d.checks.cancelDocument(r.userId));
  write('PUT', '/v1/checks/shown', S.ShownBody, 'checks', (r, b) => d.checks.setShown(r.userId, b.dimension, b.shown));
  write('POST', '/v1/checks/remove', S.DimensionBody, 'checks', (r, b) => d.checks.remove(r.userId, b.dimension));
  // Stars and bug reports: read by administrators inside Olora, never mailed
  get('/v1/feedback', 'feedback', (r) => d.feedback.mine(r.userId));
  write('PUT', '/v1/feedback/rating', S.RatingBody, 'feedback', (r, b) => d.feedback.rate(r.userId, b), { limit: ['rating', 40, DAY] });
  write('POST', '/v1/feedback/bug', S.BugBody, 'feedback', (r, b) => d.feedback.bug(r.userId, b), { status: 201, limit: ['bug', 10, DAY] });
  get('/v1/admin/feedback', 'feedback', (r) => d.feedback.list(r.userId));
  write('POST', '/v1/admin/feedback/:id/done', S.Empty, 'feedback', (r, _b, id) => d.feedback.done(r.userId, id));
  // Crashes and failures the app reports by itself, signed in or not (an app that cannot start is the worst case). Read by administrators only.
  routes.push({ method: 'POST', path: '/v1/app/problems', public: true, bodyLimit: 48 * 1024, async handle(r) {
    const who = r.userId && isUuid(r.userId) ? r.userId : null, limited = (await g.hit(`problemip:${r.ip}`, 60, HOUR)) ?? (who ? await g.hit(`problem:${who}`, 30, HOUR) : null); if (limited) return limited;
    const b = parse(S.ProblemsBody, r.body); if (!b.ok) return b.res; return respond(await d.problems.report(who, b.data.reports), 'result', 201);
  } });
  get('/v1/admin/problems', 'problems', (r) => d.problems.list(r.userId));
  write('POST', '/v1/admin/problems/:id/fixed', S.Empty, 'problem', (r, _b, id) => d.problems.fixed(r.userId, id));
  get('/v1/profile/gender', 'gender', (r) => d.checks.gender(r.userId));
  write('PUT', '/v1/profile/gender', S.GenderBody, 'gender', (r, b) => d.checks.setGender(r.userId, b));
  get('/v1/review/checks', 'review', (r) => d.checks.queue(r.userId));
  write('POST', '/v1/review/checks/:id/open', S.Empty, 'case', (r, _b, id) => d.checks.open(r.userId, id), { limit: ['caseopen', 120, HOUR] });
  write('POST', '/v1/review/checks/:id/escalate', S.Empty, 'case', (r, _b, id) => d.checks.escalate(r.userId, id));
  write('POST', '/v1/review/checks/:id/decision', S.CaseDecisionBody, 'case', (r, b, id) => d.checks.decide(r.userId, id, b));
  write('POST', '/v1/review/members/:id/revoke-check', S.CheckRevokeBody, 'case', (r, b, id) => d.checks.revoke(r.userId, id, b.dimension, b.reasonCode));
  write('POST', '/v1/review/signals/seen', S.SignalSeenBody, 'signal', (r, b) => d.checks.signalSeen(r.userId, b.id));

  // ---------------------------------------------------------------- impersonation, moderation, appeals
  routes.push({ method: 'POST', path: '/v1/impersonation-reports', async handle(r) {
    const limited = (await g.hit(`imp:${r.userId}`, 10, HOUR)) ?? (await g.hit(`impip:${r.ip}`, 50, HOUR)) ?? (await g.lookupGate(r)); if (limited) return limited;
    const k = idem(r); if (!k) return fail('INVALID_INPUT', { fields: ['Idempotency-Key'] });
    const b = parse(S.ImpersonationBody, r.body); if (!b.ok) return b.res;
    const o = await d.reports.file(r.userId, b.data, k);
    if (!o.ok && o.code === 'NOT_FOUND') await g.lookupFailed(r);
    return respond(o, 'report', 201);
  } });
  get('/v1/reports/mine', 'reports', (r) => d.reports.mine(r.userId));
  write('POST', '/v1/reports/:id/reply', S.ReplyBody, 'report', (r, b, id) => d.reports.reply(r.userId, id, b.text));
  get('/v1/moderation/me', 'moderation', (r) => d.moderation.mine(r.userId));
  write('POST', '/v1/appeals', S.AppealBody, 'appeal', (r, b) => d.moderation.appeal(r.userId, b), { status: 201, limit: ['appeal', 10, HOUR] });
  routes.push({ method: 'GET', path: '/v1/moderation/reports', async handle(r) {
    const limited = await g.hit(`read:${r.userId}`, 240, MIN); if (limited) return limited;
    const q = parse(S.QueueQuery, r.query); if (!q.ok) return q.res;
    return respond(await d.moderation.queue(r.userId, q.data.status), 'reports');
  } });
  get('/v1/moderation/reports/:id', 'report', (r) => d.moderation.detail(r.userId, pid(r)));
  write('POST', '/v1/moderation/reports/:id/notes', S.NoteBody, 'note', (r, b, id) => d.moderation.note(r.userId, id, b.note), { status: 201 });
  write('POST', '/v1/moderation/reports/:id/actions', S.ActionBody, 'action', (r, b, id) => d.moderation.act(r.userId, id, b), { status: 201 });
  write('POST', '/v1/moderation/restrictions/:id/lift', S.LiftBody, 'restriction', (r, b, id) => d.moderation.liftRestriction(r.userId, id, b.reason));
  get('/v1/moderation/appeals', 'appeals', (r) => d.moderation.appealQueue(r.userId));
  write('POST', '/v1/moderation/appeals/:id/decision', S.AppealDecisionBody, 'appeal', (r, b, id) => d.moderation.decideAppeal(r.userId, id, b.decision, b.note));

  // ---------------------------------------------------------------- discovery
  write('POST', '/v1/discovery/profile', S.UsernameOnlyBody, 'profile', (r, b) => d.discovery.card(r.userId, b.username), { lookup: true });
  write('POST', '/v1/discovery/confirm', S.UsernameOnlyBody, 'result', (r, b) => d.discovery.confirm(r.userId, b.username), { lookup: true });
  write('POST', '/v1/discover/directory', S.DirectoryBody, 'result', (r, b) => d.discovery.directory(r.userId, b), { limit: ['directory', 240, HOUR] });
  write('POST', '/v1/discovery/search', S.NameSearchBody, 'search', (r, b) => d.discovery.search(r.userId, b.query, b.communityId, b.universityId), { limit: ['namesearch', 20, 10 * MIN] });

  // ---------------------------------------------------------------- opt-in ways to be found (address book, nearby)
  get('/v1/finding', 'finding', (r) => d.finding.settings(r.userId));
  write('PUT', '/v1/finding', S.FindingBody, 'finding', (r, b) => d.finding.setSettings(r.userId, b));
  write('POST', '/v1/finding/contacts', S.ContactHashesBody, 'result', (r, b) => d.finding.matchContacts(r.userId, { emails: b.hashes, phones: b.phones ?? [] }), { limit: ['findcontacts', 120, HOUR] });
  write('POST', '/v1/finding/here', S.HereBody, 'result', (r, b) => d.finding.here(r.userId, b.lat, b.lon), { limit: ['findhere', 30, HOUR] });
  get('/v1/finding/nearby', 'result', (r) => d.finding.nearby(r.userId), ['findnearby', 60, HOUR]); // repeated queries cannot be used to probe cell by cell (Phase 4)
  write('DELETE', '/v1/finding/here', S.Empty, 'finding', (r) => d.finding.setSettings(r.userId, { nearby: false }));

  // ---------------------------------------------------------------- self-declared discovery information, people worth knowing, weekly summary
  get('/v1/profile/discovery', 'discovery', (r) => d.opportunities.mine(r.userId));
  write('PUT', '/v1/profile/discovery', S.DiscoveryProfileBody, 'discovery', (r, b) => d.opportunities.save(r.userId, b));
  write('POST', '/v1/discover/people', S.PeopleQueryBody, 'result', (r, b) => d.opportunities.people(r.userId, b), { limit: ['people', 60, HOUR] });
  write('POST', '/v1/discover/feedback', S.FeedbackBody, 'result', (r, b) => d.opportunities.feedback(r.userId, b.username, b.kind, b.reasonKind), { limit: ['feedback', 240, HOUR] });
  write('DELETE', '/v1/discover/feedback', S.Empty, 'result', (r) => d.opportunities.resetFeedback(r.userId), { limit: ['feedbackreset', 20, HOUR] });
  write('POST', '/v1/discover/dismiss', S.DismissPersonBody, 'result', (r, b) => d.opportunities.dismiss(r.userId, b.username), { limit: ['dismiss', 120, HOUR] });
  write('POST', '/v1/discover/block', S.DismissPersonBody, 'result', (r, b) => d.opportunities.blockPerson(r.userId, b.username), { limit: ['blockperson', 60, HOUR] });
  get('/v1/journal', 'journal', (r) => d.opportunities.journal(r.userId, typeof r.query?.before === 'string' ? r.query.before : undefined));
  get('/v1/insights/week', 'week', (r) => d.opportunities.week(r.userId));
  get('/v1/insights/network', 'network', (r) => d.opportunities.network(r.userId));
  get('/v1/network/explore', 'explore', (r) => d.opportunities.explore(r.userId, { via: typeof r.query?.via === 'string' ? r.query.via : undefined, limit: Number(r.query?.limit ?? 20) || 20, cursor: typeof r.query?.cursor === 'string' ? r.query.cursor : undefined, offset: Number(r.query?.offset ?? 0) || 0 }));

  // ---------------------------------------------------------------- invitations
  get('/v1/invites', 'invites', (r) => d.invites.list(r.userId));
  write('POST', '/v1/invites', S.InviteCreateBody, 'invite', (r, b) => d.invites.create(r.userId, b), { status: 201, limit: ['invmake', 20, HOUR] });
  write('POST', '/v1/invites/:id/revoke', S.Empty, 'invite', (r, _b, id) => d.invites.revoke(r.userId, id));
  write('POST', '/v1/invites/redeem', S.RedeemBody, 'result', (r, b) => d.invites.redeem(r.userId, b), { limit: ['invredeem', 20, HOUR] });
  // Public: the token travels in the body (never in a URL that would be logged). Anonymous callers are limited by IP.
  const publicInvite = (path: string, run: (r: RouteRequest, token: string) => Promise<Out<unknown>>) => routes.push({ method: 'POST', path, public: true, async handle(r) {
    const limited = (await g.hit(`invpubip:${r.ip}`, 30, 10 * MIN)) ?? (r.userId ? await g.hit(`invpub:${r.userId}`, 30, 10 * MIN) : null); if (limited) return limited;
    const b = parse(S.TokenBody, r.body); if (!b.ok) return fail('NOT_FOUND'); // malformed and unknown look the same
    return respond(await run(r, b.data.token), 'invite');
  } });
  publicInvite('/v1/invites/preview', (r, t) => d.invites.preview(t, r.userId && isUuid(r.userId) ? r.userId : null));
  // Asked by the website while it draws the inviter's page, so many visitors share one address: the ceiling is high and an unknown reference costs one indexed read.
  routes.push({ method: 'GET', path: '/v1/invites/card/:ref', public: true, async handle(r) {
    const limited = await g.hit(`invcard:${r.ip}`, 600, 10 * MIN); if (limited) return limited;
    return respond(await d.invites.card(r.params.ref ?? ''), 'card');
  } });
  publicInvite('/v1/invites/decline', (_r, t) => d.invites.declineAnonymous(t));

  // ---------------------------------------------------------------- off-network introductions
  get('/v1/offnet/connectors', 'connectors', (r) => d.offnet.connectors(r.userId));
  get('/v1/offnet', 'offnet', async (r) => {
    const [mine, invited] = await Promise.all([d.offnet.list(r.userId), d.offnet.invitedMe(r.userId)]);
    if (!mine.ok) return mine; if (!invited.ok) return invited;
    return wrapOk(Promise.resolve({ requests: mine.value, invitedMe: invited.value }));
  });
  routes.push({ method: 'POST', path: '/v1/offnet', async handle(r) {
    const limited = (await g.mutate(r)) ?? (await g.hit(`offnet:${r.userId}`, 15, HOUR)) ?? (await g.hit(`offnetip:${r.ip}`, 60, HOUR)); if (limited) return limited;
    const k = idem(r); if (!k) return respond(badKey, 'offnet');
    const b = parse(S.OffnetBody, r.body); if (!b.ok) return b.res;
    return respond(await d.offnet.create(r.userId, b.data, k), 'offnet', 201);
  } });
  write('POST', '/v1/offnet/:id/respond', S.RespondBody, 'offnet', (r, b, id) => d.offnet.respond(r.userId, id, b.decision));
  write('POST', '/v1/offnet/:id/invite', S.Empty, 'invite', (r, _b, id) => d.offnet.issueLink(r.userId, id), { status: 201, limit: ['offlink', 15, HOUR] });
  write('POST', '/v1/offnet/:id/revoke-invite', S.Empty, 'invite', (r, _b, id) => d.offnet.revokeLink(r.userId, id));
  write('POST', '/v1/offnet/:id/cancel', S.Empty, 'offnet', (r, _b, id) => d.offnet.cancel(r.userId, id));
  write('POST', '/v1/offnet/:id/withdraw', S.Empty, 'offnet', (r, _b, id) => d.offnet.targetWithdraw(r.userId, id));
  write('POST', '/v1/offnet/:id/introduce', S.Empty, 'offnet', (r, _b, id) => d.offnet.introduce(r.userId, id), { status: 201 });

  // ---------------------------------------------------------------- communities
  routes.push({ method: 'GET', path: '/v1/communities', async handle(r) {
    const limited = await g.hit(`comm:${r.userId}`, 60, MIN); if (limited) return limited;
    const q = parse(S.CommunitiesQuery, r.query); if (!q.ok) return q.res;
    return respond(await d.communities.discover(r.userId, { q: q.data.q, type: q.data.type, mine: q.data.mine === 'true' }), 'communities');
  } });
  write('POST', '/v1/communities', S.CommunityBody, 'result', (r, b) => d.communities.propose(r.userId, b), { status: 201 });
  write('POST', '/v1/communities/:id/join', S.JoinBody, 'community', (r, b, id) => d.communities.join(r.userId, id, b), { limit: ['join', 20, HOUR] });
  write('POST', '/v1/communities/:id/leave', S.Empty, 'community', (r, _b, id) => d.communities.leave(r.userId, id));
  write('PUT', '/v1/communities/:id/visibility', S.ShowBody, 'community', (r, b, id) => d.communities.setShow(r.userId, id, b.show));
  get('/v1/communities/:id/manage', 'manage', (r) => d.communities.manage(r.userId, pid(r)));
  write('POST', '/v1/communities/:id/members', S.MemberDecisionBody, 'member', (r, b, id) => d.communities.decideMember(r.userId, id, b.memberRef, b.decision));
  write('POST', '/v1/communities/:id/step-down', S.Empty, 'community', (r, _b, id) => d.communities.stepDown(r.userId, id));
  write('PATCH', '/v1/communities/:id', S.CommunityUpdateBody, 'result', (r, b, id) => d.communities.update(r.userId, id, b));
  get('/v1/review/communities', 'communities', (r) => d.communities.pending(r.userId));
  write('POST', '/v1/review/communities/:id/decision', S.CommunityDecisionBody, 'community', (r, b, id) => d.communities.decide(r.userId, id, b.status, b.verified));

  // ---------------------------------------------------------------- onboarding, outcomes, analytics
  get('/v1/onboarding', 'onboarding', (r) => d.onboarding.get(r.userId));
  write('PUT', '/v1/onboarding', S.DismissBody, 'onboarding', (r, b) => d.onboarding.dismiss(r.userId, b.dismissed));
  get('/v1/outcomes', 'outcomes', (r) => d.outcomes.mine(r.userId));
  write('PUT', '/v1/introductions/:id/outcome', S.OutcomeBody, 'result', (r, b, id) => d.outcomes.report(r.userId, id, b.outcome));
  get('/v1/analytics', 'analytics', (r) => d.analytics.dashboard(r.userId));


  return routes;
}
