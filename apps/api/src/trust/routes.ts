// Slice 5.3 route table. Same order of defence as social/routes.ts: session (and restriction gate) -> rate limit -> Zod -> service (authorisation + transaction).
// Authorisation for staff, administrator and reviewer actions lives in the services and is re-checked on every call.
import type { z } from 'zod';
import * as S from '../contracts/trust.ts';
import { idemKeySchema, IdParams } from '../contracts/index.ts';
import { fail, fromOut, parse, NO_STORE, type Route, type RouteRequest, type RouteResponse } from '../social/routes.ts';
import { ok as okOut, fail as failOut } from '../social/db.ts';
import type { Out } from '../social/db.ts';
import { isUuid } from '../social/db.ts';
import type { ContactService } from './contact.ts';
import type { IdentityService } from './identity.ts';
import type { AffiliationService } from './affiliation.ts';
import type { UniversityService } from '../university/service.ts';
import * as U from '../contracts/university.ts';
import type { TrustService } from './overview.ts';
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
import { timingSafeEqual } from 'node:crypto';

export interface TrustDeps {
  contact: ContactService; identity: IdentityService; affiliations: AffiliationService; university: UniversityService; trust: TrustService; reports: ReportService; moderation: ModerationService;
  discovery: DiscoveryService; finding: FindingService; opportunities: OpportunityService; invites: InviteService; offnet: OffnetService; communities: CommunityService; onboarding: OnboardingService; outcomes: OutcomeService; analytics: AnalyticsService;
  gate: Gate;
  members: AdminMembersService; releases: AppReleaseService; phone: OwnContactService; push?: PushService;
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
    o: { status?: number; limit?: [name: string, perUser: number, windowMs: number]; lookup?: boolean; bodyLimit?: number } = {}) => routes.push({ method, path, ...(o.bodyLimit ? { bodyLimit: o.bodyLimit } : {}), async handle(r) {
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

  // ---------------------------------------------------------------- Trust Center
  // AVAILABLE = configuration validated at start-up (trust/config.ts refuses a partial Telegram setup, so MISCONFIGURED cannot occur at run time).
  // It does NOT prove that the webhook is registered with Telegram or that a text can be delivered.
  // Explicit allow-list: never spread d.capabilities, it carries the Telegram webhook secret (leaked to every member before Gate 4-6).
  get('/v1/capabilities', 'capabilities', async () => ({ ok: true, value: { emailDelivery: d.capabilities.emailDelivery, phoneDelivery: d.capabilities.phoneDelivery, identityReview: d.capabilities.identityReview, requireVerifiedContact: d.capabilities.requireVerifiedContact, requireAccountSetup: d.capabilities.requireAccountSetup, phoneVerification: d.capabilities.phoneDelivery === true || d.capabilities.telegramSecret !== '', phoneMethods: { sms: d.capabilities.phoneDelivery === true ? 'AVAILABLE' : 'UNAVAILABLE', telegram: d.capabilities.telegramSecret !== '' ? 'AVAILABLE' : 'UNAVAILABLE' }, inviteChannels: ['link'] } }));
  get('/v1/trust', 'trust', async (r) => {
    const [contact, identity, affiliations, community, privacy, access] = await Promise.all([
      d.contact.status(r.userId), d.identity.get(r.userId), d.affiliations.mine(r.userId), d.trust.community(r.userId), d.trust.privacy(r.userId), d.trust.access(r.userId)]);
    for (const o of [contact, identity, affiliations, community, privacy, access]) if (!o.ok) return o;
    const v = <T>(o: Out<T>) => (o as { ok: true; value: T }).value;
    return { ok: true, value: { contact: v(contact), identity: v(identity), affiliations: v(affiliations), community: v(community), privacy: v(privacy), access: v(access) } };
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
    const confirmed = await d.phone.onTelegramUpdate((r.body ?? {}) as TgUpdate);
    if (confirmed) await d.finding.ensureTokens([confirmed]).catch(() => undefined); // same as the SMS route: a newly confirmed number gets its matching token (only if the member opted in)
    return { status: 200, body: { ok: true } };
  } });
  write('POST', '/v1/contact/phone/verify', S.CodeBody, 'contact', async (r, b) => { const out = await d.phone.verify(r.userId, b.code); if (out.ok) await d.finding.ensureTokens([r.userId]).catch(() => undefined); return out; }, { limit: ['phonecheck', 15, HOUR] });
  get('/v1/account/setup', 'setup', (r) => d.phone.setup(r.userId, { mail: d.capabilities.emailDelivery, enforce: d.capabilities.requireAccountSetup }));
  write('POST', '/v1/account/password/code', S.Empty, 'code', (r) => d.phone.passwordCode(r.userId), { status: 201, limit: ['pwcode', 5, HOUR] });
  write('POST', '/v1/account/password/add', S.PasswordAddBody, 'setup', (r, b) => d.phone.addPassword(r.userId, b.code, b.password, { mail: d.capabilities.emailDelivery, enforce: d.capabilities.requireAccountSetup }), { limit: ['pwadd', 10, HOUR] });
  write('POST', '/v1/admin/app/ticket', S.ReleaseTicketBody, 'result', (r, b) => d.releases.ticket(r.userId, b.build), { limit: ['apkticket', 20, HOUR] });
  write('POST', '/v1/admin/app/publish', S.ReleasePublishBody, 'result', (r, b) => d.releases.publish(r.userId, b), { limit: ['apkpub', 20, HOUR] });
  get('/v1/admin/app/releases', 'result', (r) => d.releases.list(r.userId));
  get('/v1/app/release', 'result', () => d.releases.latest());
  if (d.push) { const push = d.push; // phone push: an installed app registers or removes its own delivery address
    write('PUT', '/v1/devices/push', S.PushTokenBody, 'push', (r, b) => push.register(r.userId, b.token), { limit: ['pushreg', 30, HOUR] });
    write('PUT', '/v1/devices/web-push', S.WebPushBody, 'push', (r, b) => push.registerWeb(r.userId, b), { limit: ['webpushreg', 30, HOUR] });
    write('POST', '/v1/devices/web-push/remove', S.WebPushRemoveBody, 'push', (r, b) => push.unregisterWeb(r.userId, b.endpoint), { limit: ['webpushrm', 30, HOUR] });
    get('/v1/devices/web-push/key', 'result', async () => (push.webKey ? okOut({ publicKey: push.webKey }) : failOut<{ publicKey: string }>('NOT_FOUND')));
    write('POST', '/v1/devices/push/remove', S.PushTokenBody, 'push', (r, b) => push.unregister(r.userId, b.token), { limit: ['pushrm', 30, HOUR] });
  }
  write('PUT', '/v1/contact/phone', S.PhoneBody, 'contact', (r, b) => d.phone.set(r.userId, b.phone), { limit: ['phone', 20, HOUR] });

  // ---------------------------------------------------------------- administrators: members (searched by POST so that nothing typed appears in an address or a log)
  write('POST', '/v1/admin/members/search', S.MemberSearchBody, 'result', (r, b) => d.members.search(r.userId, b), { limit: ['adminsearch', 120, 10 * MIN] });
  get('/v1/admin/members/:id', 'member', (r) => d.members.detail(r.userId, pid(r)));
  write('POST', '/v1/admin/members/:id/block', S.BlockMemberBody, 'member', (r, b, id) => d.members.block(r.userId, id, b), { limit: ['adminblock', 60, HOUR] });
  write('POST', '/v1/admin/members/:id/unblock', S.LiftBody, 'member', (r, b, id) => d.members.unblock(r.userId, id, b.reason), { limit: ['adminblock', 60, HOUR] });

  // ---------------------------------------------------------------- institutions and affiliations
  routes.push({ method: 'GET', path: '/v1/institutions', async handle(r) {
    const limited = await g.hit(`read:${r.userId}`, 240, MIN); if (limited) return limited;
    const q = parse(S.InstitutionsQuery, r.query); if (!q.ok) return q.res;
    return respond(await d.affiliations.institutions(r.userId, q.data.q ?? ''), 'institutions');
  } });
  write('POST', '/v1/institutions', S.InstitutionBody, 'institution', (r, b) => d.affiliations.createInstitution(r.userId, b), { status: 201 });
  write('PUT', '/v1/institutions/:id/status', S.InstitutionStatusBody, 'institution', (r, b, id) => d.affiliations.setInstitutionStatus(r.userId, id, b.status));
  write('PUT', '/v1/institutions/:id/admins', S.InstitutionAdminBody, 'admin', (r, b, id) => d.affiliations.setAdmin(r.userId, id, b.username, b.admin));
  get('/v1/institutions/:id/codes', 'codes', (r) => d.affiliations.inviteCodes(r.userId, pid(r)));
  write('POST', '/v1/institutions/:id/codes', S.InstitutionCodeBody, 'code', (r, b, id) => d.affiliations.createInviteCode(r.userId, id, b.relation, b.expiresInDays), { status: 201 });
  write('POST', '/v1/institution-codes/:id/revoke', S.Empty, 'code', (r, _b, id) => d.affiliations.revokeInviteCode(r.userId, id));
  write('POST', '/v1/affiliations/email/start', S.InstitutionEmailBody, 'code', (r, b) => d.affiliations.startEmail(r.userId, b.institutionId, b.email), { status: 201, limit: ['instotp', 5, HOUR] });
  write('POST', '/v1/affiliations/email/verify', S.CodeBody, 'affiliation', (r, b) => d.affiliations.verifyEmail(r.userId, b.code), { limit: ['otpcheck', 15, HOUR] });
  write('POST', '/v1/affiliations/redeem', S.RedeemCodeBody, 'affiliation', (r, b) => d.affiliations.redeemInviteCode(r.userId, b.code), { limit: ['instredeem', 10, HOUR] });
  write('POST', '/v1/affiliations', S.AffiliationClaimBody, 'affiliation', (r, b) => d.affiliations.claim(r.userId, b), { status: 201 });
  write('POST', '/v1/affiliations/:id/withdraw', S.Empty, 'affiliation', (r, _b, id) => d.affiliations.withdraw(r.userId, id));
  write('PUT', '/v1/affiliations/:id/visibility', S.VisibilityBody, 'affiliation', (r, b, id) => d.affiliations.setVisibility(r.userId, id, b.visible));
  get('/v1/review/affiliations', 'queue', (r) => d.affiliations.queue(r.userId));
  write('POST', '/v1/review/affiliations/:id/decision', S.AffiliationDecisionBody, 'affiliation', (r, b, id) => d.affiliations.decide(r.userId, id, b));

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
  write('POST', '/v1/discovery/search', S.NameSearchBody, 'search', (r, b) => d.discovery.search(r.userId, b.query, b.communityId), { limit: ['namesearch', 20, 10 * MIN] });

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

  // ---------------------------------------------------------------- University Connect (docs/UNIVERSITY_CONNECT.md). Authorisation lives in the service and is re-checked on every call.
  const uni = d.university, DAY = 24 * HOUR;
  const q2 = <Sch extends z.ZodTypeAny>(path: string, schema: Sch, key: string, run: (r: RouteRequest, q: z.infer<Sch>) => Promise<Out<unknown>>) => routes.push({ method: 'GET', path, async handle(r) {
    const limited = await g.hit(`read:${r.userId}`, 240, MIN); if (limited) return limited;
    const q = parse(schema, r.query); if (!q.ok) return q.res; return respond(await run(r, q.data), key);
  } });
  get('/v1/university/providers', 'providers', (r) => uni.providers(r.userId));
  q2('/v1/university/institutions', U.InstQuery, 'institutions', (r, q) => uni.searchInstitutions(r.userId, q.q ?? ''));
  get('/v1/university/institutions/:id/structure', 'structure', (r) => uni.structure(r.userId, pid(r)));
  get('/v1/university/me', 'university', (r) => uni.mine(r.userId));
  write('POST', '/v1/university/education', U.EducationBody, 'education', (r, b) => uni.addEducation(r.userId, b), { status: 201 });
  write('PUT', '/v1/university/education/:id', U.EducationBody, 'education', (r, b, id) => uni.updateEducation(r.userId, id, b));
  write('PUT', '/v1/university/education/:id/visibility', U.EducationVisibilityBody, 'education', (r, b, id) => uni.setEducationVisibility(r.userId, id, b));
  write('DELETE', '/v1/university/education/:id', U.UniEmpty, 'education', (r, _b, id) => uni.deleteEducation(r.userId, id));
  write('POST', '/v1/university/occupation', U.OccupationBody, 'occupation', (r, b) => uni.addOccupation(r.userId, b), { status: 201 });
  write('DELETE', '/v1/university/occupation/:id', U.UniEmpty, 'occupation', (r, _b, id) => uni.deleteOccupation(r.userId, id));
  write('POST', '/v1/university/sessions', U.SessionBody, 'session', (r, b) => uni.startSession(r.userId, b.educationId, b.providerId), { status: 201, limit: ['unisession', 8, DAY] });
  write('POST', '/v1/university/sessions/:id/cancel', U.UniEmpty, 'session', (r, _b, id) => uni.cancelSession(r.userId, id));
  write('POST', '/v1/university/evidence', U.EvidenceBody, 'evidence', (r, b) => uni.submitEvidence(r.userId, b), { status: 201, bodyLimit: 9 * 1024 * 1024, limit: ['unievidence', 12, DAY] });
  write('POST', '/v1/university/evidence/:id/withdraw', U.UniEmpty, 'evidence', (r, _b, id) => uni.withdraw(r.userId, id));
  write('POST', '/v1/university/evidence/:id/appeal', U.AppealBody, 'appeal', (r, b, id) => uni.appeal(r.userId, id, b.note), { status: 201, limit: ['uniappeal', 5, DAY] });
  write('POST', '/v1/university/view', U.ViewBody, 'profile', (r, b) => uni.viewOf(r.userId, b.username), { lookup: true });
  write('POST', '/v1/university/search', U.SearchBody, 'result', (r, b) => uni.search(r.userId, b), { limit: ['unisearch', 120, 10 * MIN] });
  q2('/v1/university/review/cases', U.CursorQuery, 'queue', (r, q) => uni.queue(r.userId, q.cursor ? Number(q.cursor) : null));
  get('/v1/university/review/cases/:id', 'case', (r) => uni.openCase(r.userId, pid(r)));
  write('POST', '/v1/university/review/cases/:id/assign', U.UniEmpty, 'result', (r, _b, id) => uni.assign(r.userId, id));
  write('POST', '/v1/university/review/cases/:id/grant', U.UniEmpty, 'access', (r, _b, id) => uni.grant(r.userId, id), { limit: ['unigrant', 60, HOUR] });
  write('POST', '/v1/university/review/cases/:id/file', U.GrantBody, 'file', (r, b, id) => uni.download(r.userId, id, b.grant), { limit: ['unifile', 60, HOUR] });
  write('POST', '/v1/university/review/cases/:id/decision', U.ReviewDecisionBody, 'result', (r, b, id) => uni.decide(r.userId, id, b), { limit: ['unidecide', 120, HOUR] });
  write('POST', '/v1/university/review/appeals/:id/decision', U.AppealDecisionBody, 'result', (r, b, id) => uni.decideAppeal(r.userId, id, b), { limit: ['unidecide', 120, HOUR] });
  write('POST', '/v1/university/admin/directory', U.DirectoryBody, 'directory', (r, b) => uni.adminDirectory(r.userId, b), { status: 201, limit: ['unidir', 120, HOUR] });
  write('POST', '/v1/university/admin/rekey', U.RekeyBody, 'result', (r, b) => uni.rekey(r.userId, b), { limit: ['rekey', 12, HOUR] });
  write('POST', '/v1/university/admin/evidence/:id/requeue-scan', S.Empty, 'result', (r, _b, id) => uni.requeueScan(r.userId, id), { limit: ['requeue', 60, HOUR] });
  get('/v1/university/admin/keys', 'result', (r) => uni.keyStatus(r.userId));
  get('/v1/university/admin/jobs', 'jobs', (r) => uni.jobStatus(r.userId));
  get('/v1/university/admin/activity', 'activity', (r) => uni.reviewerActivity(r.userId));
  write('PUT', '/v1/university/admin/reviewers/:id/suspend', U.SuspendBody, 'result', (r, b, id) => uni.setReviewerSuspended(r.userId, id, b.suspended));

  return routes;
}
