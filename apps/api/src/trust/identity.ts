// B. Person identity check. A state machine plus an audited manual review. Olora stores WHICH checks a reviewer performed, never documents,
// selfies or biometrics. With no provider and manual review switched off, requesting a check is refused ("not available") rather than faked.
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { notify } from '../account/events.ts';
import { BaseService, hasRole, iso, optStr, trustAudit, validIds, verificationEvent } from './common.ts';

export type IdentityStatus = 'none' | 'requested' | 'in_review' | 'needs_info' | 'verified' | 'rejected' | 'revoked' | 'expired' | 'withdrawn';
export type IdentityAction = 'request' | 'withdraw' | 'claim' | 'need_info' | 'resubmit' | 'approve' | 'reject' | 'revoke' | 'expire' | 'appeal_upheld';
const TRANSITIONS: Record<IdentityAction, Partial<Record<IdentityStatus, IdentityStatus>>> = {
  request: { none: 'requested', rejected: 'requested', revoked: 'requested', expired: 'requested', withdrawn: 'requested' },
  withdraw: { requested: 'withdrawn', in_review: 'withdrawn', needs_info: 'withdrawn' },
  claim: { requested: 'in_review' },
  need_info: { in_review: 'needs_info' },
  resubmit: { needs_info: 'in_review' },
  approve: { in_review: 'verified' },
  reject: { in_review: 'rejected', needs_info: 'rejected' },
  revoke: { verified: 'revoked' },
  expire: { verified: 'expired' },
  appeal_upheld: { rejected: 'requested', revoked: 'requested' }, // an upheld appeal re-opens review; it never verifies by itself
};
/** Pure: the next status, or null when the action is not allowed from `from`. */
export const identityNext = (from: IdentityStatus, action: IdentityAction): IdentityStatus | null => TRANSITIONS[action][from] ?? null;

// What a reviewer must confirm before anyone is marked identity-verified (manual review). Each is a separate fact; none is inferred from another.
// The date of birth is typed by the reviewer from the document, used once to compute age on the server, and never stored.
export const IDENTITY_CHECKS = ['document_viewed_live', 'person_matches_document', 'name_matches_profile', 'dob_matches_document', 'age_at_least_18'] as const;
export const MIN_ADULT_AGE = 18;
/** Whole years between a YYYY-MM-DD birth date and today (UTC), or null when it is not a real past date. */
export function ageOn(dob: string, now: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob); if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]); const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || t.getTime() > now.getTime()) return null;
  let age = now.getUTCFullYear() - y; if (now.getUTCMonth() < mo - 1 || (now.getUTCMonth() === mo - 1 && now.getUTCDate() < d)) age--;
  return age;
}
export const IDENTITY_METHODS = ['live_video_document_check', 'in_person_document_check'] as const;
export const IDENTITY_REJECT_REASONS = ['document_not_acceptable', 'person_mismatch', 'name_mismatch', 'could_not_complete_check', 'suspected_fraud', 'other'] as const;
export const IDENTITY_INFO_REASONS = ['send_pictures', 'schedule_live_check', 'name_clarification', 'other'] as const;
export const IDENTITY_REVOKE_REASONS = ['new_evidence', 'issued_in_error', 'impersonation_confirmed', 'name_changed', 'other'] as const;
export const IDENTITY_VALID_MONTHS = 24, REAPPLY_AFTER_REJECT_DAYS = 7, EVIDENCE_RETENTION_DAYS = 730;

/** Seam for a future vendor. None ships with Olora. */
export interface IdentityProvider { readonly name: string; start(userId: string): Promise<{ reference: string }> }

export interface IdentityView {
  status: IdentityStatus; available: boolean; reviewMode: 'manual' | 'provider' | 'unavailable'; method: string | null; checks: string[];
  reasonCode: string | null; requestedAt: string | null; verifiedAt: string | null; expiresAt: string | null; canRequest: boolean; canAppeal: boolean; appealOpen: boolean;
}
export interface IdentityQueueItem { userId: string; displayName: string; username: string | null; status: IdentityStatus; requestedAt: string; assignedToMe: boolean; assigned: boolean; reasonCode: string | null; pictures: boolean }
export type IdentityDecision =
  | { decision: 'approve'; method: (typeof IDENTITY_METHODS)[number]; checks: string[]; expectedName: string; dateOfBirth: string; evidenceReference?: string }
  | { decision: 'reject' | 'need_info' | 'revoke'; reasonCode: string };

/** Lazy expiry shared by every reader: a verified check past its date IS expired, whether or not anything swept it yet. */
export async function expireIdentity(c: PgQueryable, userId: string): Promise<void> {
  const r = await c.query(`UPDATE identity_checks SET status = 'expired', updated_at = now() WHERE user_id = $1 AND status = 'verified' AND expires_at <= now() RETURNING user_id`, [userId]);
  if (r.rows[0]) await verificationEvent(c, { userId, dimension: 'identity', event: 'expired', from: 'verified', to: 'expired', actorId: null });
}

export class IdentityService extends BaseService {
  private readonly manual: boolean;
  private readonly provider: IdentityProvider | null;
  constructor(pool: SocialPool, o: { manualReview?: boolean; provider?: IdentityProvider | null; logger?: Logger } = {}) {
    super(pool, o.logger); this.manual = o.manualReview ?? false; this.provider = o.provider ?? null;
  }
  get reviewMode(): IdentityView['reviewMode'] { return this.provider ? 'provider' : this.manual ? 'manual' : 'unavailable'; }

  private async view(c: PgQueryable, userId: string): Promise<IdentityView> {
    await expireIdentity(c, userId);
    const { rows } = await c.query(
      `SELECT status, method, checks, reason_code, requested_at, verified_at, expires_at,
              (status = 'rejected' AND decided_at > now() - make_interval(days => $2::int)) AS cooling,
              EXISTS (SELECT 1 FROM appeals a WHERE a.user_id = $1 AND a.subject_type = 'identity_check' AND a.status = 'open') AS appeal_open,
              EXISTS (SELECT 1 FROM appeals a WHERE a.user_id = $1 AND a.subject_type = 'identity_check' AND a.created_at >= identity_checks.decided_at) AS appealed
         FROM identity_checks WHERE user_id = $1`, [userId, REAPPLY_AFTER_REJECT_DAYS]);
    const r = rows[0];
    const status = (r ? asStr(r.status) : 'none') as IdentityStatus;
    const available = this.reviewMode !== 'unavailable';
    return { status, available, reviewMode: this.reviewMode, method: optStr(r?.method), checks: (r?.checks as string[] | undefined) ?? [], reasonCode: optStr(r?.reason_code),
      requestedAt: iso(r?.requested_at), verifiedAt: iso(r?.verified_at), expiresAt: iso(r?.expires_at),
      canRequest: available && identityNext(status, 'request') !== null && r?.cooling !== true && r?.appeal_open !== true,
      canAppeal: (status === 'rejected' || status === 'revoked') && r?.appealed !== true && r?.reason_code !== 'name_changed', appealOpen: r?.appeal_open === true };
  }

  async get(userId: string): Promise<Out<IdentityView>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<IdentityView>('identity.get', async (c) => ok(await this.view(c, userId)));
  }

  /** Move one row through the machine under a row lock, writing history. */
  private async move(c: PgQueryable, userId: string, action: IdentityAction, actorId: string, set: { sql: string; params: unknown[] }, reason: string | null): Promise<Out<IdentityStatus>> {
    const cur = await c.query(`SELECT status FROM identity_checks WHERE user_id = $1 FOR UPDATE`, [userId]);
    const from = (cur.rows[0] ? asStr(cur.rows[0].status) : 'none') as IdentityStatus;
    const to = identityNext(from, action);
    if (!to || !cur.rows[0]) return fail('INVALID_STATE');
    await c.query(`UPDATE identity_checks SET status = $2, updated_at = now()${set.sql} WHERE user_id = $1`, [userId, to, ...set.params]); // set.sql: fixed fragments with $3+ placeholders
    await verificationEvent(c, { userId, dimension: 'identity', event: action, from, to, actorId, reason });
    return ok(to);
  }

  async request(userId: string): Promise<Out<IdentityView>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    if (this.reviewMode === 'unavailable') return fail('REVIEW_UNAVAILABLE');
    return this.tx<IdentityView>('identity.request', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity:${userId}`]);
      const v = await this.view(c, userId);
      if (!v.canRequest) return fail(v.status === 'rejected' ? 'COOLDOWN' : 'INVALID_STATE');
      await c.query(
        `INSERT INTO identity_checks (user_id, status) VALUES ($1,'requested') ON CONFLICT (user_id) DO UPDATE
           SET status = 'requested', method = NULL, provider = NULL, checks = '{}', verified_name = NULL, reason_code = NULL, reviewer_id = NULL,
               requested_at = now(), decided_at = NULL, verified_at = NULL, expires_at = NULL, updated_at = now()`, [userId]);
      await verificationEvent(c, { userId, dimension: 'identity', event: 'request', from: v.status, to: 'requested', actorId: userId });
      if (this.provider) {
        const { reference } = await this.provider.start(userId);
        await c.query(`UPDATE identity_checks SET provider = $2, status = 'in_review', updated_at = now() WHERE user_id = $1`, [userId, this.provider.name]);
        await c.query(`INSERT INTO verification_evidence_refs (user_id, dimension, reference, retention_until) VALUES ($1,'identity',$2, now() + make_interval(days => $3::int))`, [userId, reference.slice(0, 120), EVIDENCE_RETENTION_DAYS]);
      }
      return ok(await this.view(c, userId));
    });
  }

  async withdraw(userId: string): Promise<Out<IdentityView>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<IdentityView>('identity.withdraw', async (c) => {
      const m = await this.move(c, userId, 'withdraw', userId, { sql: '', params: [] }, null);
      return m.ok ? ok(await this.view(c, userId)) : fail(m.code);
    });
  }
  async resubmit(userId: string): Promise<Out<IdentityView>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<IdentityView>('identity.resubmit', async (c) => {
      const m = await this.move(c, userId, 'resubmit', userId, { sql: ', reason_code = NULL', params: [] }, null);
      return m.ok ? ok(await this.view(c, userId)) : fail(m.code);
    });
  }

  // ------------------------------------------------------------------ reviewers
  async queue(actorId: string): Promise<Out<IdentityQueueItem[]>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('identity.queue', async () => {
      if (!(await hasRole(this.pool, actorId, 'identity_reviewer'))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(
        `SELECT i.user_id, u.display_name, u.username, i.status, i.requested_at, i.reviewer_id, i.reason_code,
                EXISTS (SELECT 1 FROM review_cases k WHERE k.user_id = i.user_id AND k.kind = 'document' AND k.wants_identity AND k.status = 'under_review') AS pictures
           FROM identity_checks i JOIN users u ON u.id = i.user_id
          WHERE i.status IN ('requested','in_review','needs_info','verified') AND i.user_id <> $1 ORDER BY (i.status = 'verified'), i.requested_at LIMIT 100`, [actorId]);
      return ok(rows.map((r) => ({ userId: asStr(r.user_id), displayName: asStr(r.display_name), username: optStr(r.username), status: asStr(r.status) as IdentityStatus,
        requestedAt: iso(r.requested_at)!, assignedToMe: r.reviewer_id === actorId, assigned: r.reviewer_id !== null, reasonCode: optStr(r.reason_code), pictures: r.pictures === true })));
    });
  }

  private async reviewerGate(c: PgQueryable, actorId: string, userId: string): Promise<Out<null>> {
    if (!(await hasRole(c, actorId, 'identity_reviewer'))) return fail('NOT_FOUND');
    if (actorId === userId) return fail('CONFLICT_OF_INTEREST');
    return ok(null);
  }

  async claim(actorId: string, userId: string): Promise<Out<{ status: IdentityStatus }>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    return this.tx<{ status: IdentityStatus }>('identity.claim', async (c) => {
      const g = await this.reviewerGate(c, actorId, userId); if (!g.ok) return g;
      const m = await this.move(c, userId, 'claim', actorId, { sql: ', reviewer_id = $3', params: [actorId] }, null);
      return m.ok ? ok({ status: m.value }) : fail(m.code);
    });
  }

  async decide(actorId: string, userId: string, d: IdentityDecision): Promise<Out<{ status: IdentityStatus }>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    return this.tx<{ status: IdentityStatus }>('identity.decide', async (c) => {
      const g = await this.reviewerGate(c, actorId, userId); if (!g.ok) return g;
      const cur = await c.query(`SELECT i.reviewer_id, u.display_name FROM identity_checks i JOIN users u ON u.id = i.user_id WHERE i.user_id = $1 FOR UPDATE OF i, u`, [userId]);
      if (!cur.rows[0]) return fail('NOT_FOUND');
      // The assigned reviewer decides. Revocation, and an admin taking over, are the exceptions.
      if (d.decision !== 'revoke' && cur.rows[0].reviewer_id !== actorId && !(await hasRole(c, actorId, 'admin'))) return fail('FORBIDDEN');
      let m: Out<IdentityStatus>;
      if (d.decision === 'approve') {
        if (!IDENTITY_CHECKS.every((k) => d.checks.includes(k))) return fail('INVALID_INPUT');
        const name = asStr(cur.rows[0].display_name);
        if (d.expectedName !== name) return fail('INVALID_STATE'); // the name changed since the reviewer looked
        const age = ageOn(d.dateOfBirth); if (age === null) return fail('INVALID_INPUT');
        if (age < MIN_ADULT_AGE) return fail('INVALID_STATE'); // under 18: the reviewer must reject; the date is not kept
        m = await this.move(c, userId, 'approve', actorId, {
          sql: `, method = $3, checks = $4, verified_name = $5, reviewer_id = $6, reason_code = NULL, decided_at = now(), verified_at = now(), expires_at = now() + make_interval(months => $7::int)`,
          params: [d.method, [...IDENTITY_CHECKS], name, actorId, IDENTITY_VALID_MONTHS] }, null);
        if (m.ok && d.evidenceReference) {
          await c.query(`INSERT INTO verification_evidence_refs (user_id, dimension, reference, created_by, retention_until) VALUES ($1,'identity',$2,$3, now() + make_interval(days => $4::int))`, [userId, d.evidenceReference, actorId, EVIDENCE_RETENTION_DAYS]);
        }
      } else {
        const allowed: readonly string[] = d.decision === 'reject' ? IDENTITY_REJECT_REASONS : d.decision === 'revoke' ? IDENTITY_REVOKE_REASONS : IDENTITY_INFO_REASONS;
        if (!allowed.includes(d.reasonCode)) return fail('INVALID_INPUT');
        m = await this.move(c, userId, d.decision, actorId, { sql: ', reason_code = $3, reviewer_id = $4, decided_at = now()', params: [d.reasonCode, actorId] }, d.reasonCode);
      }
      if (!m.ok) return fail(m.code);
      await trustAudit(c, `identity_${d.decision}`, actorId, 'user', userId);
      await notify(c, 'check_decided', userId, userId); // says only that there is news; the screen says what
      return ok({ status: m.value });
    });
  }

  /** Evidence POINTERS, for reviewers only. No other API ever returns them. */
  async evidence(actorId: string, userId: string): Promise<Out<Array<{ reference: string; createdAt: string; retentionUntil: string }>>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    return this.guard('identity.evidence', async () => {
      const g = await this.reviewerGate(this.pool, actorId, userId); if (!g.ok) return g;
      const { rows } = await this.pool.query(`SELECT reference, created_at, retention_until FROM verification_evidence_refs WHERE user_id = $1 AND dimension = 'identity' ORDER BY created_at DESC LIMIT 50`, [userId]);
      await trustAudit(this.pool, 'identity_evidence_viewed', actorId, 'user', userId);
      return ok(rows.map((r) => ({ reference: asStr(r.reference), createdAt: iso(r.created_at)!, retentionUntil: iso(r.retention_until)! })));
    });
  }
}
