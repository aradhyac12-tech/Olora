// Administrator tools for members. Rules enforced here (and tested):
//  - administrators only; everyone else gets "not found";
//  - the list carries no contact details. Opening one member shows them, and that is written to the audit log;
//  - blocking needs a written reason the member can read; a permanent block needs at least 20 characters;
//  - an administrator cannot block themselves or another administrator;
//  - an administrator can make a member administrator or reviewer and take it back, never for themselves, so at least one administrator always stays;
//  - a blocked member keeps the right to read the decision, appeal, download their data and delete the account (moderation/gate.ts).
import { asStr, fail, ok, TxAbort, type Out } from '../social/db.ts';
import { BaseService, hasRole, iso, optStr, staffRoles, trustAudit, validIds } from '../trust/common.ts';
import { notify } from '../account/events.ts';
import { stopOutreach } from '../moderation/review.ts';
import type { PgQueryable } from '../graph/pgStore.ts';

export interface MemberBlock { kind: 'suspend_temporary' | 'suspend_permanent'; since: string; until: string | null }
export interface MemberRow { id: string; displayName: string; username: string | null; joinedAt: string; lastActiveOn: string | null; blocked: MemberBlock | null; isAdmin: boolean; isReviewer: boolean }
export interface MemberList { members: MemberRow[]; total: number; blockedTotal: number; staffTotal: number; more: boolean }
export interface MemberDetail extends MemberRow {
  email: string; emailConfirmed: boolean; phone: string | null; you: boolean;
  history: Array<{ action: string; reason: string; actor: string | null; at: string }>;
  appeals: Array<{ reason: string; status: string; at: string }>;
}
export interface BlockInput { reason: string; days?: number }

const PAGE = 30;
const SUSPENSIONS = ['suspend_temporary', 'suspend_permanent'];
const ROW = `SELECT u.id, u.display_name, u.username, u.created_at, u.last_active_on::text AS last_active_on, b.kind AS block_kind, b.created_at AS block_since, b.ends_at AS block_until,
    EXISTS (SELECT 1 FROM staff_roles s WHERE s.user_id = u.id AND s.role = 'admin') AS is_admin, EXISTS (SELECT 1 FROM staff_roles s WHERE s.user_id = u.id AND s.role = 'identity_reviewer') AS is_reviewer
  FROM users u
  LEFT JOIN LATERAL (SELECT kind, created_at, ends_at FROM account_restrictions r WHERE r.user_id = u.id AND r.kind IN ('suspend_temporary','suspend_permanent')
     AND r.lifted_at IS NULL AND (r.ends_at IS NULL OR r.ends_at > now()) ORDER BY (r.kind = 'suspend_permanent') DESC, r.ends_at DESC LIMIT 1) b ON true`;
const member = (r: Record<string, unknown>): MemberRow => ({
  id: asStr(r.id), displayName: asStr(r.display_name), username: optStr(r.username), joinedAt: iso(r.created_at)!, lastActiveOn: optStr(r.last_active_on),
  blocked: r.block_kind ? { kind: asStr(r.block_kind) as MemberBlock['kind'], since: iso(r.block_since)!, until: iso(r.block_until) } : null,
  isAdmin: r.is_admin === true, isReviewer: r.is_reviewer === true,
});
/** The text is matched literally: % and _ typed by the administrator are not wildcards. */
const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;

export class AdminMembersService extends BaseService {
  async search(actorId: string, input: { query?: string; blockedOnly?: boolean; staffOnly?: boolean; offset?: number }): Promise<Out<MemberList>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('admin.members.search', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      const text = (input.query ?? '').trim().replace(/^@/, ''), digits = text.replace(/[\s().-]/g, '');
      const phone = /^\+?[0-9]{4,}$/.test(digits) ? like(digits) : null;
      const { rows } = await this.pool.query(
        `${ROW} WHERE u.account_status <> 'deleted'
           AND ($1::text IS NULL OR u.display_name ILIKE $1 OR u.username ILIKE $1 OR u.email ILIKE $1
                OR ($2::text IS NOT NULL AND EXISTS (SELECT 1 FROM user_contacts c WHERE c.user_id = u.id AND c.phone LIKE $2)))
           AND (NOT $3::boolean OR b.kind IS NOT NULL)
           AND (NOT $6::boolean OR EXISTS (SELECT 1 FROM staff_roles s WHERE s.user_id = u.id AND s.role IN ('admin','identity_reviewer')))
         ORDER BY u.created_at DESC, u.id LIMIT $4 OFFSET $5`,
        [text ? like(text) : null, phone, input.blockedOnly === true, PAGE + 1, input.offset ?? 0, input.staffOnly === true]);
      const totals = await this.pool.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE wcim_suspended(id))::int AS blocked, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM staff_roles s WHERE s.user_id = users.id AND s.role IN ('admin','identity_reviewer')))::int AS staff FROM users WHERE account_status <> 'deleted'`);
      // That a search happened, never what was typed: the text may be someone's address or number.
      await trustAudit(this.pool, 'admin_members_searched', actorId, 'user', null, { typed: text !== '' });
      return ok({ members: rows.slice(0, PAGE).map(member), total: Number(totals.rows[0]!.total), blockedTotal: Number(totals.rows[0]!.blocked), staffTotal: Number(totals.rows[0]!.staff), more: rows.length > PAGE });
    });
  }

  async detail(actorId: string, userId: string): Promise<Out<MemberDetail>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    return this.guard('admin.members.detail', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`${ROW} WHERE u.id = $1 AND u.account_status <> 'deleted'`, [userId]);
      if (!rows[0]) return fail('NOT_FOUND');
      const [contact, history, appeals] = await Promise.all([
        this.pool.query(`SELECT u.email, c.phone, EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')) AS confirmed
          FROM users u LEFT JOIN user_contacts c ON c.user_id = u.id WHERE u.id = $1`, [userId]),
        this.pool.query(`SELECT a.action, a.reason, a.created_at, u.display_name FROM moderation_actions a LEFT JOIN users u ON u.id = a.actor_id WHERE a.subject_user_id = $1 ORDER BY a.created_at DESC LIMIT 30`, [userId]),
        this.pool.query(`SELECT reason, status, created_at FROM appeals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`, [userId]),
      ]);
      // Written before the answer leaves: if it cannot be recorded, nothing is shown.
      await trustAudit(this.pool, 'admin_contact_viewed', actorId, 'user', userId);
      const c = contact.rows[0]!;
      return ok({ ...member(rows[0]), email: asStr(c.email), emailConfirmed: c.confirmed === true, phone: optStr(c.phone), you: actorId === userId,
        history: history.rows.map((h) => ({ action: asStr(h.action), reason: asStr(h.reason), actor: optStr(h.display_name), at: iso(h.created_at)! })),
        appeals: appeals.rows.map((a) => ({ reason: asStr(a.reason), status: asStr(a.status), at: iso(a.created_at)! })) });
    });
  }

  /** Locks the member and checks that this administrator may act on them. */
  private async target(c: PgQueryable, actorId: string, userId: string): Promise<Out<true>> {
    if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
    const u = await c.query(`SELECT 1 FROM users WHERE id = $1 AND account_status <> 'deleted' FOR UPDATE`, [userId]);
    if (!u.rows[0]) return fail('NOT_FOUND');
    if (actorId === userId) return fail('CONFLICT_OF_INTEREST');
    if ((await staffRoles(c, userId)).includes('admin')) return fail('FORBIDDEN');
    return ok(true);
  }

  /** Gives or takes back a role. One change at a time, so two administrators cannot remove each other in the same moment and leave none. */
  async setRole(actorId: string, userId: string, role: 'admin' | 'identity_reviewer', on: boolean): Promise<Out<{ isAdmin: boolean; isReviewer: boolean }>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    return this.tx<{ isAdmin: boolean; isReviewer: boolean }>('admin.members.role', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['staff_roles']);
      if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
      const u = (await c.query(`SELECT account_status, wcim_suspended(id) AS blocked FROM users WHERE id = $1 AND account_status <> 'deleted' FOR UPDATE`, [userId])).rows[0]; if (!u) return fail('NOT_FOUND');
      if (actorId === userId) return fail('CONFLICT_OF_INTEREST');
      if (on && (u.account_status !== 'active' || u.blocked === true)) return fail('INVALID_STATE'); // nobody who is blocked is given access to other people's documents
      const r = on ? await c.query(`INSERT INTO staff_roles (user_id, role) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING role`, [userId, role]) : await c.query(`DELETE FROM staff_roles WHERE user_id = $1 AND role = $2 RETURNING role`, [userId, role]);
      const could = !!(await c.query(`SELECT 1 FROM staff_roles WHERE user_id = $1 AND role IN ('admin','identity_reviewer') AND role <> $2`, [userId, role])).rows[0];
      const now = await staffRoles(c, userId), can = now.includes('admin') || now.includes('identity_reviewer');
      if (r.rows[0]) { await trustAudit(c, on ? 'staff_role_granted' : 'staff_role_revoked', actorId, 'user', userId, { role }); if (!can) await c.query(`UPDATE review_cases SET reviewer_id = NULL WHERE reviewer_id = $1 AND status = 'under_review'`, [userId]); // what they had open goes back to the list
        if (on && !could) { const w = (await c.query(`SELECT id FROM review_cases WHERE status = 'under_review' AND user_id <> $1 ORDER BY submitted_at NULLS LAST LIMIT 1`, [userId])).rows[0]; if (w) await notify(c, 'check_waiting', userId, asStr(w.id)); } } // checks that came in before they could review: told once, not once per check
      return ok({ isAdmin: now.includes('admin'), isReviewer: now.includes('identity_reviewer') });
    });
  }

  /** `days` makes it temporary; without it the block lasts until an administrator lifts it. */
  async block(actorId: string, userId: string, input: BlockInput): Promise<Out<{ blocked: true }>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    const reason = input.reason.trim(), temporary = input.days !== undefined;
    return this.tx<{ blocked: true }>('admin.members.block', async (c) => {
      const t = await this.target(c, actorId, userId); if (!t.ok) return t;
      if (reason.length < (temporary ? 3 : 20) || reason.length > 500) return fail('INVALID_INPUT');
      const kind = temporary ? 'suspend_temporary' : 'suspend_permanent';
      const live = await c.query(`SELECT 1 FROM account_restrictions WHERE user_id = $1 AND kind = $2 AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > now())`, [userId, kind]);
      if (live.rows[0]) throw new TxAbort(fail('INVALID_STATE'));
      const a = await c.query(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason) VALUES ($1,$2,$3,$4) RETURNING id`, [userId, actorId, kind, reason]);
      await c.query(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1,$2,$3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(days => $4::int) END)`,
        [userId, a.rows[0]!.id, kind, input.days ?? null]);
      await stopOutreach(c, userId);
      await trustAudit(c, 'admin_member_blocked', actorId, 'user', userId, { kind });
      return ok({ blocked: true as const });
    });
  }

  /** Lifts every block on the member. Other limits set from a report are left to the report tools. */
  async unblock(actorId: string, userId: string, reasonIn: string): Promise<Out<{ blocked: false }>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    const reason = reasonIn.trim();
    return this.tx<{ blocked: false }>('admin.members.unblock', async (c) => {
      const t = await this.target(c, actorId, userId); if (!t.ok) return t;
      if (reason.length < 3 || reason.length > 500) return fail('INVALID_INPUT');
      const lifted = await c.query(`UPDATE account_restrictions SET lifted_at = now() WHERE user_id = $1 AND kind = ANY($2::text[]) AND lifted_at IS NULL AND (ends_at IS NULL OR ends_at > now()) RETURNING id`, [userId, SUSPENSIONS]);
      if (!lifted.rows[0]) return fail('INVALID_STATE');
      for (const r of lifted.rows) await c.query(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason, target_id) VALUES ($1,$2,'lift_restriction',$3,$4)`, [userId, actorId, reason, r.id]);
      await trustAudit(c, 'admin_member_unblocked', actorId, 'user', userId);
      return ok({ blocked: false as const });
    });
  }
}
