// Moderator review, restrictions and appeals. Rules enforced here (and tested):
//  - staff only; a party to a report cannot review it; staff accounts can only be acted on by an admin;
//  - nothing happens to anyone without an explicit decision with a written reason; there is no automatic suspension;
//  - permanent suspension is admin-only and needs a substantial reason;
//  - an appeal is decided by someone other than the person who made the original decision;
//  - the reported person is never told who reported them.
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, TxAbort, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, hasRole, iso, optStr, staffRoles, trustAudit, validIds, verificationEvent } from '../trust/common.ts';
import { affiliationLabel, type AffiliationMethod, type InstitutionType } from '../trust/affiliation.ts';
import { identityNext, type IdentityStatus } from '../trust/identity.ts';

export const MOD_ACTIONS = ['dismiss', 'request_info', 'restrict_profile', 'suspend_temporary', 'suspend_introductions', 'suspend_permanent', 'remove_affiliation', 'revoke_identity'] as const;
export type ModAction = (typeof MOD_ACTIONS)[number];
const APPEALABLE: ReadonlySet<string> = new Set(['restrict_profile', 'suspend_temporary', 'suspend_introductions', 'suspend_permanent', 'remove_affiliation', 'revoke_identity']);
export interface ActInput { action: ModAction; reason: string; targetId?: string; days?: number }

export interface QueueItem { id: string; kind: string; reason: string; status: string; createdAt: string; reportedName: string; reportedUsername: string | null; openReportsAboutSubject: number; replied: boolean }
export interface ReportDetail extends QueueItem {
  details: string | null; evidenceUrl: string | null; infoRequest: string | null; reporterReply: string | null;
  notes: Array<{ note: string; author: string | null; at: string }>;
  history: Array<{ id: string; action: string; reason: string; actor: string | null; at: string }>;
  restrictions: Array<{ id: string; kind: string; since: string; endsAt: string | null }>;
  affiliations: Array<{ id: string; label: string; institution: string; status: string }>; identityStatus: string;
}
export interface MyModeration {
  restrictions: Array<{ kind: string; since: string; endsAt: string | null }>;
  decisions: Array<{ actionId: string; action: string; reason: string; at: string; appeal: { status: string; note: string | null } | null; canAppeal: boolean }>;
  identityAppeals: Array<{ status: string; note: string | null; at: string }>;
}
export interface AppealItem { id: string; subjectType: string; action: string | null; originalReason: string | null; appealReason: string; displayName: string; username: string | null; createdAt: string }

/** Pending invitations and off-network requests involving a suspended account end immediately. */
export async function stopOutreach(c: PgQueryable, userId: string): Promise<void> {
  await c.query(`UPDATE invite_links SET revoked_at = now() WHERE revoked_at IS NULL AND (owner_id = $1 OR offnet_id IN (SELECT id FROM offnet_requests WHERE requester_id = $1 OR connector_id = $1))`, [userId]);
  await c.query(`UPDATE offnet_requests SET status = 'cancelled', closed_at = now() WHERE closed_at IS NULL AND (requester_id = $1 OR connector_id = $1)`, [userId]);
}

export class ModerationService extends BaseService {
  constructor(pool: SocialPool, logger?: Logger) { super(pool, logger); }

  async queue(actorId: string, status: 'open' | 'closed' = 'open'): Promise<Out<QueueItem[]>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('moderation.queue', async () => {
      if (!(await hasRole(this.pool, actorId, 'moderator'))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`${QUEUE_SQL}
         WHERE (r.status IN ('open','needs_info')) = $2::boolean AND r.reporter_id <> $1 AND r.reported_user_id <> $1
         ORDER BY (r.status = 'needs_info'), (r.kind <> 'impersonation'), r.created_at LIMIT 100`, [actorId, status === 'open']);
      return ok(rows.map(queueItem));
    });
  }

  private async open(c: PgQueryable, actorId: string, reportId: string, lock: boolean): Promise<Out<Record<string, unknown>>> {
    if (!(await hasRole(c, actorId, 'moderator'))) return fail('NOT_FOUND');
    if (lock) await c.query(`SELECT 1 FROM reports WHERE id = $1 FOR UPDATE`, [reportId]);
    const { rows } = await c.query(`${QUEUE_SQL} WHERE r.id = $2 AND $1::uuid IS NOT NULL`, [actorId, reportId]);
    const r = rows[0];
    if (!r) return fail('NOT_FOUND');
    if (r.reporter_id === actorId || r.reported_user_id === actorId) return fail('CONFLICT_OF_INTEREST');
    return ok(r);
  }

  async detail(actorId: string, reportId: string): Promise<Out<ReportDetail>> {
    if (!validIds(actorId, reportId)) return fail('NOT_FOUND');
    return this.guard('moderation.detail', async () => {
      const o = await this.open(this.pool, actorId, reportId, false);
      if (!o.ok) return o;
      const r = o.value, subject = asStr(r.reported_user_id);
      const [notes, history, restrictions, affs, idc] = await Promise.all([
        this.pool.query(`SELECT n.note, n.created_at, u.display_name FROM report_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.report_id = $1 ORDER BY n.id`, [reportId]),
        this.pool.query(`SELECT a.id, a.action, a.reason, a.created_at, u.display_name FROM moderation_actions a LEFT JOIN users u ON u.id = a.actor_id WHERE a.subject_user_id = $1 ORDER BY a.created_at DESC LIMIT 50`, [subject]),
        this.pool.query(`SELECT id, kind, created_at, ends_at FROM account_restrictions WHERE user_id = $1 AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > now()) ORDER BY created_at`, [subject]),
        this.pool.query(`SELECT a.id, a.method, a.status, i.name, i.type FROM affiliations a JOIN institutions i ON i.id = a.institution_id WHERE a.user_id = $1 AND a.status IN ('pending','verified') ORDER BY a.created_at`, [subject]),
        this.pool.query(`SELECT CASE WHEN status = 'verified' AND expires_at <= now() THEN 'expired' ELSE status END AS status FROM identity_checks WHERE user_id = $1`, [subject]),
      ]);
      await trustAudit(this.pool, 'report_viewed', actorId, 'report', reportId);
      return ok({ ...queueItem(r), details: optStr(r.details), evidenceUrl: optStr(r.evidence_url), infoRequest: optStr(r.info_request), reporterReply: optStr(r.reporter_reply),
        notes: notes.rows.map((n) => ({ note: asStr(n.note), author: optStr(n.display_name), at: iso(n.created_at)! })),
        history: history.rows.map((h) => ({ id: asStr(h.id), action: asStr(h.action), reason: asStr(h.reason), actor: optStr(h.display_name), at: iso(h.created_at)! })),
        restrictions: restrictions.rows.map((x) => ({ id: asStr(x.id), kind: asStr(x.kind), since: iso(x.created_at)!, endsAt: iso(x.ends_at) })),
        affiliations: affs.rows.map((a) => ({ id: asStr(a.id), label: affiliationLabel(asStr(a.type) as InstitutionType, asStr(a.method) as AffiliationMethod), institution: asStr(a.name), status: asStr(a.status) })),
        identityStatus: idc.rows[0] ? asStr(idc.rows[0].status) : 'none' });
    });
  }

  async note(actorId: string, reportId: string, note: string): Promise<Out<{ added: true }>> {
    if (!validIds(actorId, reportId)) return fail('NOT_FOUND');
    return this.tx<{ added: true }>('moderation.note', async (c) => {
      const o = await this.open(c, actorId, reportId, false); if (!o.ok) return o;
      await c.query(`INSERT INTO report_notes (report_id, author_id, note) VALUES ($1,$2,$3)`, [reportId, actorId, note]);
      return ok({ added: true as const });
    });
  }

  async act(actorId: string, reportId: string, input: ActInput): Promise<Out<{ actionId: string; reportStatus: string }>> {
    if (!validIds(actorId, reportId)) return fail('NOT_FOUND');
    return this.tx<{ actionId: string; reportStatus: string }>('moderation.act', async (c) => {
      const o = await this.open(c, actorId, reportId, true); if (!o.ok) return o;
      const r = o.value, subject = asStr(r.reported_user_id), status = asStr(r.status);
      const isAdmin = await hasRole(c, actorId, 'admin');
      // A report already actioned can take further actions (e.g. restrict AND remove an affiliation); a dismissed one is closed.
      if (!['open', 'needs_info', 'actioned'].includes(status)) return fail('INVALID_STATE');
      if (status === 'actioned' && (input.action === 'dismiss' || input.action === 'request_info')) return fail('INVALID_STATE');
      if ((await staffRoles(c, subject)).length > 0 && !isAdmin && input.action !== 'dismiss' && input.action !== 'request_info') return fail('FORBIDDEN');
      if (input.action === 'suspend_permanent' && (!isAdmin || input.reason.length < 20)) return fail(isAdmin ? 'INVALID_INPUT' : 'FORBIDDEN');
      if (input.action === 'request_info' && input.reason.length > 500) return fail('INVALID_INPUT');
      if ((input.action === 'suspend_temporary') !== (input.days !== undefined)) return fail('INVALID_INPUT');
      if ((input.action === 'remove_affiliation') !== (input.targetId !== undefined)) return fail('INVALID_INPUT');
      await c.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [subject]);

      const a = await c.query(`INSERT INTO moderation_actions (report_id, subject_user_id, actor_id, action, reason, target_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [reportId, subject, actorId, input.action, input.reason, input.targetId ?? null]);
      const actionId = asStr(a.rows[0]!.id);
      let next = 'actioned';
      switch (input.action) {
        case 'dismiss': next = 'dismissed'; break;
        case 'request_info': next = 'needs_info'; break;
        case 'remove_affiliation': {
          const x = await c.query(`UPDATE affiliations SET status = 'revoked', reason_code = 'impersonation_confirmed', is_visible = false, reviewer_id = $3, updated_at = now()
             WHERE id = $1 AND user_id = $2 AND status IN ('pending','verified') RETURNING id`, [input.targetId, subject, actorId]);
          if (!x.rows[0]) abort('NOT_FOUND');
          await verificationEvent(c, { userId: subject, dimension: 'affiliation', subjectId: input.targetId!, event: 'moderator_removed', to: 'revoked', actorId, reason: 'impersonation_confirmed' });
          break;
        }
        case 'revoke_identity': {
          const cur = await c.query(`SELECT status FROM identity_checks WHERE user_id = $1 FOR UPDATE`, [subject]);
          const from = (cur.rows[0] ? asStr(cur.rows[0].status) : 'none') as IdentityStatus;
          if (!identityNext(from, 'revoke')) abort('INVALID_STATE');
          await c.query(`UPDATE identity_checks SET status = 'revoked', reason_code = 'impersonation_confirmed', reviewer_id = $2, decided_at = now(), updated_at = now() WHERE user_id = $1`, [subject, actorId]);
          await verificationEvent(c, { userId: subject, dimension: 'identity', event: 'revoke', from, to: 'revoked', actorId, reason: 'impersonation_confirmed' });
          break;
        }
        default: {
          const live = await c.query(`SELECT 1 FROM account_restrictions WHERE user_id = $1 AND kind = $2 AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > now())`, [subject, input.action]);
          if (live.rows[0]) abort('INVALID_STATE');
          await c.query(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1,$2,$3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(days => $4::int) END)`, [subject, actionId, input.action, input.days ?? null]);
          if (input.action !== 'restrict_profile') await stopOutreach(c, subject);
        }
      }
      await c.query(`UPDATE reports SET status = $2, info_request = CASE WHEN $2 = 'needs_info' THEN $3 ELSE info_request END,
        resolved_at = CASE WHEN $2 IN ('dismissed','actioned') THEN coalesce(resolved_at, now()) END WHERE id = $1`, [reportId, next, input.reason]);
      await trustAudit(c, `moderation_${input.action}`, actorId, 'report', reportId, { actionId });
      return ok({ actionId, reportStatus: next });
    });
  }

  async liftRestriction(actorId: string, restrictionId: string, reason: string): Promise<Out<{ lifted: true }>> {
    if (!validIds(actorId, restrictionId)) return fail('NOT_FOUND');
    return this.tx<{ lifted: true }>('moderation.lift', async (c) => {
      if (!(await hasRole(c, actorId, 'moderator'))) return fail('NOT_FOUND');
      const cur = await c.query(`SELECT user_id, kind FROM account_restrictions WHERE id = $1 AND lifted_at IS NULL FOR UPDATE`, [restrictionId]);
      const x = cur.rows[0];
      if (!x) return fail('NOT_FOUND');
      if (x.user_id === actorId) return fail('CONFLICT_OF_INTEREST');
      if (x.kind === 'suspend_permanent' && !(await hasRole(c, actorId, 'admin'))) return fail('FORBIDDEN');
      await c.query(`UPDATE account_restrictions SET lifted_at = now() WHERE id = $1`, [restrictionId]);
      await c.query(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason, target_id) VALUES ($1,$2,'lift_restriction',$3,$4)`, [x.user_id, actorId, reason, restrictionId]);
      await trustAudit(c, 'moderation_lift', actorId, 'restriction', restrictionId);
      return ok({ lifted: true as const });
    });
  }

  // ------------------------------------------------------------------ the affected person
  async mine(userId: string): Promise<Out<MyModeration>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('moderation.mine', async () => {
      const [res, acts, ids] = await Promise.all([
        this.pool.query(`SELECT kind, created_at, ends_at FROM account_restrictions WHERE user_id = $1 AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > now()) ORDER BY created_at`, [userId]),
        this.pool.query(`SELECT a.id, a.action, a.reason, a.created_at, p.status AS appeal_status, p.decision_note FROM moderation_actions a LEFT JOIN appeals p ON p.action_id = a.id
          WHERE a.subject_user_id = $1 AND a.action = ANY($2::text[]) ORDER BY a.created_at DESC LIMIT 50`, [userId, [...APPEALABLE]]),
        this.pool.query(`SELECT status, decision_note, created_at FROM appeals WHERE user_id = $1 AND subject_type = 'identity_check' ORDER BY created_at DESC LIMIT 20`, [userId]),
      ]);
      return ok({
        restrictions: res.rows.map((r) => ({ kind: asStr(r.kind), since: iso(r.created_at)!, endsAt: iso(r.ends_at) })),
        decisions: acts.rows.map((a) => ({ actionId: asStr(a.id), action: asStr(a.action), reason: asStr(a.reason), at: iso(a.created_at)!,
          appeal: a.appeal_status === null ? null : { status: asStr(a.appeal_status), note: optStr(a.decision_note) }, canAppeal: a.appeal_status === null })),
        identityAppeals: ids.rows.map((r) => ({ status: asStr(r.status), note: optStr(r.decision_note), at: iso(r.created_at)! })),
      });
    });
  }

  async appeal(userId: string, input: { actionId: string; reason: string } | { subject: 'identity_check'; reason: string }): Promise<Out<{ id: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ id: string }>('appeal.create', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`appeal:${userId}`]);
      if ('actionId' in input) {
        const a = await c.query(`SELECT action FROM moderation_actions WHERE id = $1 AND subject_user_id = $2`, [input.actionId, userId]);
        if (!a.rows[0] || !APPEALABLE.has(asStr(a.rows[0].action))) return fail('NOT_FOUND');
        const r = await c.query(`INSERT INTO appeals (user_id, subject_type, action_id, reason) VALUES ($1,'moderation_action',$2,$3) RETURNING id`, [userId, input.actionId, input.reason]);
        return ok({ id: asStr(r.rows[0]!.id) });
      }
      const i = await c.query(`SELECT status, reason_code, EXISTS (SELECT 1 FROM appeals a WHERE a.user_id = $1 AND a.subject_type = 'identity_check' AND a.created_at >= identity_checks.decided_at) AS appealed
        FROM identity_checks WHERE user_id = $1 FOR UPDATE`, [userId]);
      const x = i.rows[0];
      if (!x || !['rejected', 'revoked'].includes(asStr(x.status)) || x.reason_code === 'name_changed') return fail('INVALID_STATE');
      if (x.appealed === true) return fail('ALREADY_EXISTS');
      const r = await c.query(`INSERT INTO appeals (user_id, subject_type, reason) VALUES ($1,'identity_check',$2) RETURNING id`, [userId, input.reason]);
      return ok({ id: asStr(r.rows[0]!.id) });
    }, fail('ALREADY_EXISTS'));
  }

  /** Open appeals this person may decide: never their own, never one about a decision they made. */
  async appealQueue(actorId: string): Promise<Out<AppealItem[]>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('appeal.queue', async () => {
      const mod = await hasRole(this.pool, actorId, 'moderator'), idr = await hasRole(this.pool, actorId, 'identity_reviewer');
      if (!mod && !idr) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(
        `SELECT p.id, p.subject_type, p.reason AS appeal_reason, p.created_at, a.action, coalesce(a.reason, i.reason_code) AS original, u.display_name, u.username
           FROM appeals p JOIN users u ON u.id = p.user_id
           LEFT JOIN moderation_actions a ON a.id = p.action_id
           LEFT JOIN identity_checks i ON i.user_id = p.user_id AND p.subject_type = 'identity_check'
          WHERE p.status = 'open' AND p.user_id <> $1 AND (
               (p.subject_type = 'moderation_action' AND $2::boolean AND a.actor_id IS DISTINCT FROM $1)
            OR (p.subject_type = 'identity_check' AND $3::boolean AND i.reviewer_id IS DISTINCT FROM $1))
          ORDER BY p.created_at LIMIT 100`, [actorId, mod, idr]);
      return ok(rows.map((r) => ({ id: asStr(r.id), subjectType: asStr(r.subject_type), action: optStr(r.action), originalReason: optStr(r.original), appealReason: asStr(r.appeal_reason),
        displayName: asStr(r.display_name), username: optStr(r.username), createdAt: iso(r.created_at)! })));
    });
  }

  async decideAppeal(actorId: string, appealId: string, decision: 'upheld' | 'denied', note: string): Promise<Out<{ status: string; effect: string }>> {
    if (!validIds(actorId, appealId)) return fail('NOT_FOUND');
    return this.tx<{ status: string; effect: string }>('appeal.decide', async (c) => {
      const cur = await c.query(`SELECT user_id, subject_type, action_id, status FROM appeals WHERE id = $1 FOR UPDATE`, [appealId]);
      const p = cur.rows[0];
      if (!p || !(await hasRole(c, actorId, p.subject_type === 'identity_check' ? 'identity_reviewer' : 'moderator'))) return fail('NOT_FOUND');
      if (p.user_id === actorId) return fail('CONFLICT_OF_INTEREST');
      if (p.status !== 'open') return fail('INVALID_STATE');
      const userId = asStr(p.user_id);
      let effect = 'none';
      if (p.subject_type === 'identity_check') {
        const i = await c.query(`SELECT status, reviewer_id FROM identity_checks WHERE user_id = $1 FOR UPDATE`, [userId]);
        if (i.rows[0]?.reviewer_id === actorId) return fail('CONFLICT_OF_INTEREST');
        const from = (i.rows[0] ? asStr(i.rows[0].status) : 'none') as IdentityStatus;
        if (decision === 'upheld' && identityNext(from, 'appeal_upheld')) {
          await c.query(`UPDATE identity_checks SET status = 'requested', reason_code = NULL, reviewer_id = NULL, requested_at = now(), decided_at = NULL, updated_at = now() WHERE user_id = $1`, [userId]);
          await verificationEvent(c, { userId, dimension: 'identity', event: 'appeal_upheld', from, to: 'requested', actorId });
          effect = 'review_reopened';
        }
      } else {
        const a = await c.query(`SELECT action, actor_id, target_id FROM moderation_actions WHERE id = $1`, [p.action_id]);
        const act = a.rows[0]!;
        if (act.actor_id === actorId) return fail('CONFLICT_OF_INTEREST');
        if (act.action === 'suspend_permanent' && !(await hasRole(c, actorId, 'admin'))) return fail('FORBIDDEN');
        if (decision === 'upheld') effect = await this.reverse(c, actorId, userId, asStr(p.action_id), asStr(act.action), optStr(act.target_id));
      }
      await c.query(`UPDATE appeals SET status = $2, decided_by = $3, decision_note = $4, decided_at = now() WHERE id = $1`, [appealId, decision, actorId, note]);
      await trustAudit(c, `appeal_${decision}`, actorId, 'appeal', appealId, { effect });
      return ok({ status: decision, effect });
    });
  }

  private async reverse(c: PgQueryable, actorId: string, userId: string, actionId: string, action: string, targetId: string | null): Promise<string> {
    if (action === 'remove_affiliation') {
      const r = await c.query(`UPDATE affiliations a SET status = CASE WHEN a.verified_at IS NOT NULL THEN 'verified' ELSE 'pending' END, reason_code = NULL, updated_at = now()
         WHERE a.id = $1 AND a.user_id = $2 AND a.status = 'revoked' AND (a.expires_at IS NULL OR a.expires_at > now())
           AND NOT EXISTS (SELECT 1 FROM affiliations b WHERE b.user_id = a.user_id AND b.institution_id = a.institution_id AND b.status IN ('pending','verified'))
           AND NOT EXISTS (SELECT 1 FROM affiliations b WHERE b.email_hash = a.email_hash AND b.status = 'verified') RETURNING status`, [targetId, userId]);
      if (!r.rows[0]) return 'not_restorable';
      await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: targetId, event: 'appeal_upheld', from: 'revoked', to: asStr(r.rows[0].status), actorId });
      return 'affiliation_restored';
    }
    if (action === 'revoke_identity') {
      // Restore only if the original check is still valid for the current name; otherwise it goes back to review.
      const r = await c.query(`UPDATE identity_checks i SET
            status = CASE WHEN i.expires_at > now() AND i.verified_name = u.display_name THEN 'verified' ELSE 'requested' END, reason_code = NULL, decided_at = now(), updated_at = now()
          FROM users u WHERE i.user_id = $1 AND u.id = i.user_id AND i.status = 'revoked' RETURNING i.status`, [userId]);
      if (!r.rows[0]) return 'not_restorable';
      await verificationEvent(c, { userId, dimension: 'identity', event: 'appeal_upheld', from: 'revoked', to: asStr(r.rows[0].status), actorId });
      return r.rows[0].status === 'verified' ? 'identity_restored' : 'review_reopened';
    }
    const r = await c.query(`UPDATE account_restrictions SET lifted_at = now() WHERE action_id = $1 AND lifted_at IS NULL RETURNING id`, [actionId]);
    return r.rows.length ? 'restriction_lifted' : 'none';
  }
}

const QUEUE_SQL = `SELECT r.id, r.kind, r.reason, r.status, r.created_at, r.reporter_id, r.reported_user_id, r.details, r.evidence_url, r.info_request, r.reporter_reply,
       u.display_name, u.username,
       (SELECT count(*)::int FROM reports o WHERE o.reported_user_id = r.reported_user_id AND o.status IN ('open','needs_info')) AS open_about
  FROM reports r JOIN users u ON u.id = r.reported_user_id`;
const queueItem = (r: Record<string, unknown>): QueueItem => ({ id: asStr(r.id), kind: asStr(r.kind), reason: asStr(r.reason), status: asStr(r.status), createdAt: iso(r.created_at)!,
  reportedName: asStr(r.display_name), reportedUsername: optStr(r.username), openReportsAboutSubject: Number(r.open_about), replied: r.reporter_reply !== null });

/** Roll the whole decision back (including the action row already inserted) and answer with `code`. */
const abort = (code: 'INVALID_STATE' | 'NOT_FOUND'): never => { throw new TxAbort(fail(code)); };
