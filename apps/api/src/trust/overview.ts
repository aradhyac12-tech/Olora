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
const COLUMN: Record<keyof TrustPrivacyPatch, string> = { findableByName: 'discoverable', showContactVerified: 'show_contact_verified', showIdentityCheck: 'show_identity_check',
  showMutualConnections: 'show_mutual_connections', showAccountAge: 'show_account_age', allowOffnetRequests: 'allow_offnet_requests' };

export interface CommunityConfirmation { mutuallyConfirmed: number; signalActive: boolean; shownToOthers: boolean; minCounterpartAgeDays: number }
export interface HistoryEntry { dimension: 'contact' | 'identity' | 'live' | 'photo' | 'age'; event: string; from: string | null; to: string; reasonCode: string | null; byYou: boolean; at: string }

export class TrustService extends BaseService {
  constructor(pool: SocialPool, logger?: Logger) { super(pool, logger); }

  async privacy(userId: string): Promise<Out<PrivacySettings>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('trust.privacy.get', async () => {
      const { rows } = await this.pool.query(`SELECT discoverable, accepts_introductions, findable_by_name, show_trust_count, show_contact_verified, show_identity_check, show_mutual_connections, show_account_age, allow_offnet_requests FROM users WHERE id = $1`, [userId]);
      const r = rows[0];
      if (!r) return fail('NOT_FOUND');
      return ok({ discoverable: r.discoverable === true, acceptsIntroductions: r.accepts_introductions === true, findableByName: r.discoverable === true, showTrustCount: r.show_trust_count === true,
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
      const held = await this.pool.query('SELECT wcim_age_held($1::uuid) AS h', [userId]).then((x) => x.rows[0]?.h === true, () => false); // no such function before migration 0058
      if (held) return ok({ staffRoles: roles, institutionAdmin: false, communityAdmin: false, restricted: ['age_hold'] });
      for (const k of ['restrict_profile', 'suspend_introductions', 'suspend_temporary', 'suspend_permanent'] as const) if (await hasRestriction(this.pool, userId, [k])) restricted.push(k);
      return ok({ staffRoles: roles, institutionAdmin: a.rows[0]!.inst === true, communityAdmin: a.rows[0]!.comm === true, restricted });
    });
  }
}

// ---------------------------------------------------------------- unified claims (the one list the Trust Center and its preview are built from)
export type ClaimStatus = 'verified' | 'pending' | 'not_verified' | 'expired' | 'revoked' | 'rejected' | 'unavailable';
export type ClaimType = 'email' | 'phone' | 'identity' | 'community';
/** Only fields that are safe for the owner to see. No documents, notes, addresses or numbers. `scope` says what the claim does NOT prove. */
export interface TrustClaim {
  id: string; type: ClaimType; title: string; status: ClaimStatus; label: string; method: string | null; issuer: string | null;
  verifiedAt: string | null; expiresAt: string | null; visibility: 'shown' | 'hidden' | 'never_public'; scope: string;
}
export interface ClaimParts {
  contact: { verified: boolean; method: string | null; verifiedAt: string | null; deliveryAvailable: boolean };
  phone: { verified: boolean; deliveryAvailable: boolean; hasNumber: boolean } | null;
  identity: { status: string; available: boolean; method: string | null; verifiedAt: string | null; expiresAt: string | null };
  /** From the backend's provider-backed evidence only, and only while it is current. Null otherwise. */
  idvSignals?: { nameMatched: boolean; dobMatched: boolean; ageConfirmed: boolean; provider: string | null; verifiedAt: string | null; expiresAt: string | null } | null;
  community: { signalActive: boolean; shownToOthers: boolean };
  privacy: { showContactVerified: boolean; showIdentityCheck: boolean };
}
const IDENTITY_STATUS: Record<string, ClaimStatus> = { none: 'not_verified', requested: 'pending', in_review: 'pending', needs_info: 'pending', verified: 'verified', rejected: 'rejected', revoked: 'revoked', expired: 'expired', withdrawn: 'not_verified' };

/** Pure. Statuses are taken from the services, never from the client. "unavailable" is used only when this server cannot run the check at all. */
export function buildClaims(p: ClaimParts): TrustClaim[] {
  const out: TrustClaim[] = [];
  out.push({ id: 'email', type: 'email', title: 'Email', status: p.contact.verified ? 'verified' : p.contact.deliveryAvailable ? 'not_verified' : 'unavailable',
    label: p.contact.verified ? 'Email address confirmed' : 'Email not confirmed', method: p.contact.verified ? (p.contact.method === 'oauth_provider' ? 'Sign-in provider' : 'One-time code') : null, issuer: p.contact.verified ? 'Email provider' : null,
    verifiedAt: p.contact.verifiedAt, expiresAt: null, visibility: p.privacy.showContactVerified ? 'shown' : 'hidden', scope: 'Shows you control this email address. It does not show who you are. The address itself is never shown.' });
  if (p.phone) out.push({ id: 'phone', type: 'phone', title: 'Mobile number', status: p.phone.verified ? 'verified' : p.phone.deliveryAvailable || p.phone.hasNumber ? 'not_verified' : 'unavailable',
    label: p.phone.verified ? 'Mobile number confirmed' : 'Mobile number not confirmed', method: p.phone.verified ? 'One-time code' : null, issuer: null, verifiedAt: null, expiresAt: null, visibility: 'never_public',
    scope: 'Shows you control this number. It does not show who you are, and the number is never shown to others.' });
  const i = p.identity, ist = !i.available && i.status === 'none' ? 'unavailable' : IDENTITY_STATUS[i.status] ?? 'not_verified';
  out.push({ id: 'identity', type: 'identity', title: 'Identity check', status: ist, label: ist === 'verified' && p.idvSignals ? 'Identity verified by an authorised provider' : ist === 'verified' ? 'Identity checked by a reviewer' : ist === 'unavailable' ? 'Identity checks are not available' : ist === 'pending' ? 'Identity check in progress' : 'Identity not checked',
    method: ist === 'verified' ? (p.idvSignals ? 'Authorised identity provider' : 'Live document check by a reviewer') : null, issuer: ist === 'verified' ? (p.idvSignals ? p.idvSignals.provider : 'Olora reviewer') : null, verifiedAt: i.verifiedAt, expiresAt: i.expiresAt, visibility: p.privacy.showIdentityCheck ? 'shown' : 'hidden',
    scope: p.idvSignals ? 'An authorised provider confirmed your legal name and date of birth. Olora keeps no document and no credential number. Valid for 24 months.' : 'A reviewer saw an identity document live and compared the person and the name. No copy is kept. Valid for 24 months, and ends if your name changes.' });
  const g = p.idvSignals;
  if (g) for (const [id, title, on, yes, scope] of [['idv-name', 'Legal name matched', g.nameMatched, 'Legal name matched the provider’s record', 'The name you entered matched the provider’s record. The name is never shown to others.'],
    ['idv-dob', 'Date of birth matched', g.dobMatched, 'Date of birth matched the provider’s record', 'The date you entered matched the provider’s record. The date is never shown to anyone.'],
    ['idv-age', '18+ confirmed', g.ageConfirmed, 'Confirmed 18 or older', 'Worked out from the provider-confirmed date of birth. Your age is never shown.']] as const)
    out.push({ id, type: 'identity', title, status: on ? 'verified' : 'not_verified', label: on ? yes : title + ' not confirmed', method: on ? 'Authorised identity provider' : null, issuer: on ? g.provider : null, verifiedAt: on ? g.verifiedAt : null, expiresAt: on ? g.expiresAt : null, visibility: 'never_public', scope });
  out.push({ id: 'community', type: 'community', title: 'Network context', status: p.community.signalActive ? 'verified' : 'not_verified', label: p.community.signalActive ? 'Has mutually confirmed connections' : 'No confirmed connections yet', method: 'Mutual confirmation', issuer: 'Other members',
    verifiedAt: null, expiresAt: null, visibility: p.community.shownToOthers ? 'shown' : 'hidden', scope: 'A relationship signal. It does not prove who you are and cannot rule out coordinated or duplicate accounts.' });
  return out;
}
/** Counts only. Never a score, never ranked. */
export const claimSummary = (c: TrustClaim[]) => ({ verified: c.filter((x) => x.status === 'verified' && x.type !== 'community' && !x.id.startsWith('idv-')).length, pending: c.filter((x) => x.status === 'pending').length });
