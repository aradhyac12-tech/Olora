// Onboarding checklist, introduction outcomes ("did it connect the right people?") and the aggregate pilot dashboard.
import type { Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, hasRole, isContactVerified, metric, validIds } from '../trust/common.ts';

export type StepId = 'account' | 'communities' | 'profile' | 'contact' | 'people' | 'invites' | 'routes';
export interface Onboarding { dismissed: boolean; steps: Array<{ id: StepId; done: boolean; optional: boolean; available: boolean }> }
export type Outcome = 'connected' | 'wrong_person' | 'no_contact';

export class OnboardingService extends BaseService {
  private readonly canVerify: boolean;
  constructor(pool: SocialPool, o: { logger?: Logger; contactVerificationAvailable?: boolean } = {}) { super(pool, o.logger); this.canVerify = o.contactVerificationAvailable ?? false; }

  /** Every "done" is read from real rows; nothing is ticked on the person's behalf. */
  async get(userId: string): Promise<Out<Onboarding>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('onboarding.get', async () => {
      const { rows } = await this.pool.query(
        `SELECT u.onboarding_dismissed_at, (u.username IS NOT NULL AND (u.headline IS NOT NULL OR u.avatar_url IS NOT NULL)) AS profile,
                EXISTS (SELECT 1 FROM community_members m WHERE m.user_id = u.id AND m.status IN ('active','pending')) AS communities,
                EXISTS (SELECT 1 FROM relationships r WHERE (r.source_user_id = u.id OR r.target_user_id = u.id) AND r.revoked_at IS NULL) AS people,
                EXISTS (SELECT 1 FROM invite_links l WHERE l.owner_id = u.id) AS invites,
                EXISTS (SELECT 1 FROM wcim_trusted_relationships t WHERE t.source_user_id = u.id OR t.target_user_id = u.id) AS routes
           FROM users u WHERE u.id = $1`, [userId]);
      const r = rows[0];
      if (!r) return fail('NOT_FOUND');
      const verified = await isContactVerified(this.pool, userId);
      const step = (id: StepId, done: boolean, optional = true, available = true) => ({ id, done, optional, available });
      return ok({ dismissed: r.onboarding_dismissed_at !== null, steps: [
        step('account', true, false), step('communities', r.communities === true), step('profile', r.profile === true, false),
        step('contact', verified, false, this.canVerify || verified), step('people', r.people === true), step('invites', r.invites === true), step('routes', r.routes === true)] });
    });
  }
  async dismiss(userId: string, dismissed: boolean): Promise<Out<{ dismissed: boolean }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('onboarding.dismiss', async () => {
      await this.pool.query(`UPDATE users SET onboarding_dismissed_at = CASE WHEN $2::boolean THEN now() END WHERE id = $1`, [userId, dismissed]);
      return ok({ dismissed });
    });
  }
}

export class OutcomeService extends BaseService {
  constructor(pool: SocialPool, logger?: Logger) { super(pool, logger); }
  /** Only the requester and the target of an ACCEPTED introduction can say how it went. One answer each; it can be corrected. */
  async report(userId: string, requestId: string, outcome: Outcome): Promise<Out<{ outcome: Outcome }>> {
    if (!validIds(userId, requestId)) return fail('NOT_FOUND');
    return this.tx<{ outcome: Outcome }>('outcome.report', async (c) => {
      const r = await c.query(`SELECT status FROM introduction_requests WHERE id = $1 AND (requester_id = $2 OR target_id = $2) FOR SHARE`, [requestId, userId]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      if (r.rows[0].status !== 'accepted') return fail('INVALID_STATE');
      await c.query(`INSERT INTO introduction_outcomes (request_id, user_id, outcome) VALUES ($1,$2,$3) ON CONFLICT (request_id, user_id) DO UPDATE SET outcome = EXCLUDED.outcome, created_at = now()`, [requestId, userId, outcome]);
      return ok({ outcome });
    });
  }
  async mine(userId: string): Promise<Out<Array<{ introductionId: string; outcome: Outcome }>>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('outcome.mine', async () => {
      const { rows } = await this.pool.query(`SELECT request_id, outcome FROM introduction_outcomes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`, [userId]);
      return ok(rows.map((r) => ({ introductionId: asStr(r.request_id), outcome: asStr(r.outcome) as Outcome })));
    });
  }
}

/** Counts of 1-4 are shown as "<5" so a small pilot cannot be de-anonymised from the totals. */
export const SMALL = 5;
export type Aggregate = number | '<5';
export const suppress = (n: number): Aggregate => (n > 0 && n < SMALL ? '<5' : n);
/** No percentage from a tiny sample, nor from a suppressed numerator (the percentage would give the hidden count back). */
export const rate = (num: number, den: number): number | null => (den >= SMALL && suppress(num) !== '<5' ? Math.round((num / den) * 1000) / 10 : null);

export interface Dashboard {
  generatedAt: string; windowDays: number;
  /** The number this product exists for: new connections both people confirmed, plus introductions everyone agreed to, in the last 7 days. */
  weeklyMeaningfulConnections: Aggregate; previousWeek: Aggregate;
  /** People who joined in the window, and how far they have come. Read from real rows; nothing is tracked per person. */
  funnel: Record<'joined' | 'asked' | 'connected' | 'introduced', Aggregate>;
  discovery: Record<'suggestionsShown' | 'nothingToSuggest' | 'profilesOpened' | 'connectionRequests', Aggregate>;
  successfulIntroductions: Aggregate; wrongPersonReports: Aggregate;
  /** Conversations and plans in the window: totals only, never who, never text. */
  conversations: Record<'started' | 'fromIntroduction' | 'firstMessage' | 'replied' | 'proposed' | 'accepted' | 'declined' | 'rescheduled' | 'cancelled' | 'confirmed' | 'repeat' | 'reports' | 'blocks', Aggregate> & { medianHoursToReply: number | null };
  counts: Record<'registered' | 'active' | 'completedProfiles' | 'verifiedContacts' | 'activeCommunities' | 'mutualConnections' | 'successfulDiscoveries' | 'introductionRequests' | 'acceptedIntroductions' | 'invitationsCreated' | 'membersFromInvitations' | 'communityJoins' | 'impersonationReports', Aggregate>;
  rates: { connectorResponsePercent: number | null; recipientAcceptancePercent: number | null; medianHoursToComplete: Aggregate | null; inviteConversionPercent: number | null; acceptancePercent: number | null; profileCompletionPercent: number | null };
}

export class AnalyticsService extends BaseService {
  constructor(pool: SocialPool, logger?: Logger) { super(pool, logger); }
  /** Whole-deployment totals only, for staff admins and analysts. No per-person or per-community breakdown exists. */
  async dashboard(actorId: string): Promise<Out<Dashboard>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('analytics.dashboard', async () => {
      if (!(await hasRole(this.pool, actorId, 'analyst'))) return fail('NOT_FOUND');
      const days = 30;
      const { rows } = await this.pool.query(`SELECT
        (SELECT count(*) FROM users WHERE account_status = 'active') AS registered,
        (SELECT count(*) FROM users WHERE account_status = 'active' AND last_active_on > current_date - $1::int) AS active,
        (SELECT count(*) FROM users WHERE account_status = 'active' AND username IS NOT NULL AND (headline IS NOT NULL OR avatar_url IS NOT NULL)) AS completed_profiles,
        (SELECT count(*) FROM contact_verifications) AS verified_contacts,
        (SELECT count(*) FROM communities c WHERE c.status = 'approved' AND EXISTS (SELECT 1 FROM community_members m WHERE m.community_id = c.id AND m.status = 'active')) AS active_communities,
        (SELECT count(*) FROM wcim_trusted_relationships) AS mutual,
        (SELECT coalesce(sum(n), 0) FROM metric_daily WHERE metric = 'discovery_confirmed' AND day > current_date - $1::int) AS discoveries,
        (SELECT count(*) FROM introduction_requests) AS intro_requests,
        (SELECT count(*) FROM introduction_requests WHERE status = 'accepted') AS intro_accepted,
        (SELECT count(*) FROM introduction_requests r WHERE r.status = 'accepted'
            AND (SELECT count(*) FROM introduction_outcomes o WHERE o.request_id = r.id AND o.outcome = 'connected' AND o.user_id IN (r.requester_id, r.target_id)) = 2) AS intro_completed,
        (SELECT count(DISTINCT request_id) FROM introduction_outcomes WHERE outcome = 'wrong_person') AS wrong_person,
        (SELECT count(*) FROM invite_links) AS invites,
        (SELECT count(DISTINCT invite_id) FROM invite_redemptions WHERE outcome = 'accepted' AND new_account) AS converted_links,
        (SELECT count(*) FROM invite_redemptions WHERE outcome = 'accepted' AND new_account) AS joined,
        (SELECT coalesce(sum(n), 0) FROM metric_daily WHERE metric = 'community_joined' AND day > current_date - $1::int) AS community_joins,
        (SELECT count(*) FROM introduction_requests WHERE status <> 'cancelled') AS asked_connector,
        (SELECT count(*) FROM introduction_requests WHERE connector_accepted_at IS NOT NULL OR status = 'declined') AS connector_answered,
        (SELECT count(*) FROM introduction_requests WHERE connector_accepted_at IS NOT NULL AND status IN ('accepted','declined')) AS recipient_answered,
        (SELECT coalesce(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM decided_at - created_at) / 3600), 0) FROM introduction_requests WHERE status = 'accepted') AS median_hours,
        (SELECT count(*) FROM relationships WHERE direction = 'mutual' AND verification_status = 'confirmed' AND confirmed_at > now() - interval '7 days')
          + (SELECT count(*) FROM introduction_requests WHERE status = 'accepted' AND decided_at > now() - interval '7 days') AS wmc,
        (SELECT count(*) FROM relationships WHERE direction = 'mutual' AND verification_status = 'confirmed' AND confirmed_at > now() - interval '14 days' AND confirmed_at <= now() - interval '7 days')
          + (SELECT count(*) FROM introduction_requests WHERE status = 'accepted' AND decided_at > now() - interval '14 days' AND decided_at <= now() - interval '7 days') AS wmc_before,
        f.joined AS f_joined, f.asked AS f_asked, f.connected AS f_connected, f.introduced AS f_introduced,
        (SELECT coalesce(sum(n), 0) FROM metric_daily WHERE metric = 'discovery_shown' AND day > current_date - $1::int) AS d_shown,
        (SELECT coalesce(sum(n), 0) FROM metric_daily WHERE metric = 'discovery_empty' AND day > current_date - $1::int) AS d_empty,
        (SELECT coalesce(sum(n), 0) FROM metric_daily WHERE metric = 'profile_viewed' AND day > current_date - $1::int) AS d_viewed,
        (SELECT count(*) FROM relationships WHERE direction = 'mutual' AND initiated_by IS NOT NULL AND created_at > now() - make_interval(days => $1::int)) AS d_requests,
        (SELECT count(*) FROM reports WHERE kind = 'impersonation') AS impersonation
        FROM (SELECT count(*) AS joined, count(*) FILTER (WHERE asked OR connected OR introduced) AS asked, count(*) FILTER (WHERE connected) AS connected, count(*) FILTER (WHERE introduced) AS introduced
                FROM (SELECT EXISTS (SELECT 1 FROM relationships r WHERE r.initiated_by = u.id) OR EXISTS (SELECT 1 FROM introduction_requests q WHERE q.requester_id = u.id) AS asked,
                             EXISTS (SELECT 1 FROM wcim_trusted_relationships t WHERE t.source_user_id = u.id OR t.target_user_id = u.id) AS connected,
                             EXISTS (SELECT 1 FROM introduction_requests q WHERE q.status = 'accepted' AND (q.requester_id = u.id OR q.target_id = u.id)) AS introduced
                        FROM users u WHERE u.account_status = 'active' AND u.created_at > now() - make_interval(days => $1::int)) p) f`, [days]);
      const v = (k: string) => Number(rows[0]![k]);
      return ok({ conversations: await this.conversations(days), generatedAt: new Date().toISOString(), windowDays: days, weeklyMeaningfulConnections: suppress(v('wmc')), previousWeek: suppress(v('wmc_before')),
        funnel: { joined: suppress(v('f_joined')), asked: suppress(v('f_asked')), connected: suppress(v('f_connected')), introduced: suppress(v('f_introduced')) },
        discovery: { suggestionsShown: suppress(v('d_shown')), nothingToSuggest: suppress(v('d_empty')), profilesOpened: suppress(v('d_viewed')), connectionRequests: suppress(v('d_requests')) },
        successfulIntroductions: suppress(v('intro_completed')), wrongPersonReports: suppress(v('wrong_person')),
        counts: { registered: suppress(v('registered')), active: suppress(v('active')), completedProfiles: suppress(v('completed_profiles')), verifiedContacts: suppress(v('verified_contacts')),
          activeCommunities: suppress(v('active_communities')), mutualConnections: suppress(v('mutual')), successfulDiscoveries: suppress(v('discoveries')), introductionRequests: suppress(v('intro_requests')),
          acceptedIntroductions: suppress(v('intro_accepted')), invitationsCreated: suppress(v('invites')), membersFromInvitations: suppress(v('joined')), communityJoins: suppress(v('community_joins')), impersonationReports: suppress(v('impersonation')) },
        rates: { connectorResponsePercent: rate(v('connector_answered'), v('asked_connector')), recipientAcceptancePercent: rate(v('intro_accepted'), v('recipient_answered')), medianHoursToComplete: v('intro_accepted') >= SMALL ? Math.round(v('median_hours') * 10) / 10 : null, inviteConversionPercent: rate(v('converted_links'), v('invites')), acceptancePercent: rate(v('intro_accepted'), v('intro_requests')), profileCompletionPercent: rate(v('completed_profiles'), v('registered')) } });
    });
  }
  private async conversations(days: number): Promise<Dashboard['conversations']> {
    const names = { started: 'conversation_created', fromIntroduction: 'conversation_from_introduction', firstMessage: 'first_message_sent', replied: 'conversation_reply_received', proposed: 'activity_proposed', accepted: 'activity_accepted',
      declined: 'activity_declined', rescheduled: 'activity_rescheduled', cancelled: 'activity_cancelled', confirmed: 'meeting_confirmed_by_participants', repeat: 'activity_repeat' } as const;
    const m = new Map((await this.pool.query(`SELECT metric, sum(n) AS n FROM metric_daily WHERE metric = ANY($1::text[]) AND day > current_date - $2::int GROUP BY metric`, [Object.values(names), days])).rows.map((r) => [String(r.metric), Number(r.n)]));
    const x = (await this.pool.query(`SELECT
      (SELECT count(*) FROM reports WHERE kind = 'message' AND created_at > now() - make_interval(days => $1::int)) AS reports,
      (SELECT count(*) FROM blocks b WHERE b.created_at > now() - make_interval(days => $1::int)) AS blocks,
      (SELECT count(*) FROM (SELECT 1 FROM messages a WHERE a.created_at > now() - make_interval(days => $1::int) GROUP BY a.conversation_id HAVING count(DISTINCT a.sender_id) = 2) t) AS two_sided,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM reply - opened) / 3600) FROM (
          SELECT min(a.created_at) AS opened, min(a.created_at) FILTER (WHERE a.sender_id <> f.sender_id) AS reply
            FROM messages a JOIN LATERAL (SELECT sender_id FROM messages z WHERE z.conversation_id = a.conversation_id ORDER BY z.id LIMIT 1) f ON true
           WHERE a.created_at > now() - make_interval(days => $1::int) GROUP BY a.conversation_id) q WHERE reply IS NOT NULL) AS hours`, [days])).rows[0]!;
    const out = Object.fromEntries(Object.entries(names).map(([k, v]) => [k, suppress(m.get(v) ?? 0)])) as Record<keyof typeof names, Aggregate>;
    return { ...out, reports: suppress(Number(x.reports)), blocks: suppress(Number(x.blocks)), medianHoursToReply: Number(x.two_sided) >= SMALL ? Math.round(Number(x.hours) * 10) / 10 : null };
  }
  /** Count a confirmed "yes, this is the person" once per viewer per person per day, without recording either id in analytics. */
  async discoveryConfirmed(): Promise<void> { await metric(this.pool, 'discovery_confirmed'); }
}
