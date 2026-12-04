// D. Community confirmation (the mutual-confirmation graph, shown as a relationship signal, never a score), history, and display consent.
import type { Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, hasRestriction, iso, optStr, staffRoles, trustAudit, validIds, type StaffRole } from './common.ts';

/** A counterpart only counts toward the signal if their email is verified and the account is at least this old (cheap Sybil resistance, not proof). */
export const SIGNAL_MIN_AGE_DAYS = 14;
/** SQL: true when user `$col` has at least one trusted relationship with an established, contact-verified counterpart. */
export const communitySignalSql = (col: string) => `EXISTS (
  SELECT 1 FROM wcim_trusted_relationships t
    JOIN users o ON o.id = CASE WHEN t.source_user_id = ${col} THEN t.target_user_id ELSE t.source_user_id END
    JOIN contact_verifications cv ON cv.user_id = o.id AND cv.value_hash = encode(sha256(convert_to(o.email, 'UTF8')), 'hex')
   WHERE (t.source_user_id = ${col} OR t.target_user_id = ${col}) AND o.account_status = 'active' AND o.created_at <= now() - interval '${SIGNAL_MIN_AGE_DAYS} days')`;

export interface PrivacySettings {
  discoverable: boolean; acceptsIntroductions: boolean; findableByName: boolean; showTrustCount: boolean; showContactVerified: boolean;
  showIdentityCheck: boolean; showMutualConnections: boolean; showAccountAge: boolean; allowOffnetRequests: boolean;
}
export type TrustPrivacyPatch = Partial<Pick<PrivacySettings, 'findableByName' | 'showContactVerified' | 'showIdentityCheck' | 'showMutualConnections' | 'showAccountAge' | 'allowOffnetRequests'>>;
const COLUMN: Record<keyof TrustPrivacyPatch, string> = { findableByName: 'findable_by_name', showContactVerified: 'show_contact_verified', showIdentityCheck: 'show_identity_check',
  showMutualConnections: 'show_mutual_connections', showAccountAge: 'show_account_age', allowOffnetRequests: 'allow_offnet_requests' };

export interface CommunityConfirmation { mutuallyConfirmed: number; signalActive: boolean; shownToOthers: boolean; minCounterpartAgeDays: number }
export interface HistoryEntry { dimension: 'contact' | 'identity' | 'affiliation'; event: string; from: string | null; to: string; reasonCode: string | null; byYou: boolean; at: string }

export class TrustService extends BaseService {
  constructor(pool: SocialPool, logger?: Logger) { super(pool, logger); }

  async privacy(userId: string): Promise<Out<PrivacySettings>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('trust.privacy.get', async () => {
      const { rows } = await this.pool.query(`SELECT discoverable, accepts_introductions, findable_by_name, show_trust_count, show_contact_verified, show_identity_check, show_mutual_connections, show_account_age, allow_offnet_requests FROM users WHERE id = $1`, [userId]);
      const r = rows[0];
      if (!r) return fail('NOT_FOUND');
      return ok({ discoverable: r.discoverable === true, acceptsIntroductions: r.accepts_introductions === true, findableByName: r.findable_by_name === true, showTrustCount: r.show_trust_count === true,
        showContactVerified: r.show_contact_verified === true, showIdentityCheck: r.show_identity_check === true, showMutualConnections: r.show_mutual_connections === true,
        showAccountAge: r.show_account_age === true, allowOffnetRequests: r.allow_offnet_requests === true });
    });
  }

  async setPrivacy(userId: string, patch: TrustPrivacyPatch): Promise<Out<PrivacySettings>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const keys = (Object.keys(COLUMN) as Array<keyof TrustPrivacyPatch>).filter((k) => patch[k] !== undefined);
    if (keys.length === 0) return fail('INVALID_INPUT');
    const done = await this.tx<null>('trust.privacy.set', async (c) => {
      const r = await c.query(`UPDATE users SET ${keys.map((k, i) => `${COLUMN[k]} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING id`, [userId, ...keys.map((k) => patch[k])]); // column names are fixed literals
      if (!r.rows[0]) return fail('NOT_FOUND');
      await trustAudit(c, 'trust_privacy_changed', userId, 'user', userId, Object.fromEntries(keys.map((k) => [k, patch[k]!])));
      return ok(null);
    });
    return done.ok ? this.privacy(userId) : fail(done.code);
  }

  async community(userId: string): Promise<Out<CommunityConfirmation>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('trust.community', async () => {
      const { rows } = await this.pool.query(
        `SELECT (SELECT count(*)::int FROM wcim_trusted_relationships t WHERE t.source_user_id = u.id OR t.target_user_id = u.id) AS n, u.show_trust_count, ${communitySignalSql('u.id')} AS signal
           FROM users u WHERE u.id = $1`, [userId]);
      const r = rows[0];
      return r ? ok({ mutuallyConfirmed: Number(r.n), signalActive: r.signal === true, shownToOthers: r.show_trust_count === true, minCounterpartAgeDays: SIGNAL_MIN_AGE_DAYS }) : fail('NOT_FOUND');
    });
  }

  async history(userId: string): Promise<Out<HistoryEntry[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('trust.history', async () => {
      const { rows } = await this.pool.query(`SELECT dimension, event, from_status, to_status, reason_code, actor_id, created_at FROM verification_events WHERE user_id = $1 ORDER BY id DESC LIMIT 100`, [userId]);
      return ok(rows.map((r) => ({ dimension: asStr(r.dimension) as HistoryEntry['dimension'], event: asStr(r.event), from: optStr(r.from_status), to: asStr(r.to_status), reasonCode: optStr(r.reason_code), byYou: r.actor_id === userId, at: iso(r.created_at)! })));
    });
  }

  /** What this account may do, for the client to build its navigation. Staff roles are re-checked server-side on every staff call. */
  async access(userId: string): Promise<Out<{ staffRoles: StaffRole[]; institutionAdmin: boolean; communityAdmin: boolean; restricted: string[] }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('trust.access', async () => {
      const roles = await staffRoles(this.pool, userId);
      const a = await this.pool.query(`SELECT EXISTS (SELECT 1 FROM institution_admins WHERE user_id = $1) AS inst,
        EXISTS (SELECT 1 FROM community_members m JOIN communities c ON c.id = m.community_id WHERE m.user_id = $1 AND m.role = 'admin' AND m.status = 'active' AND c.status = 'approved') AS comm`, [userId]);
      const restricted: string[] = [];
      for (const k of ['restrict_profile', 'suspend_introductions', 'suspend_temporary', 'suspend_permanent'] as const) if (await hasRestriction(this.pool, userId, [k])) restricted.push(k);
      return ok({ staffRoles: roles, institutionAdmin: a.rows[0]!.inst === true, communityAdmin: a.rows[0]!.comm === true, restricted });
    });
  }
}
