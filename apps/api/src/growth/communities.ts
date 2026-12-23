// Communities: places to say "I belong here". Membership creates NO relationship, NO introduction path and NO member directory.
// This file never reads or writes the relationships table.
import type { PgQueryable } from '../graph/pgStore.ts';
import { notify } from '../account/events.ts';
import type { Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, HIDDEN_KINDS, hasRestriction, hasRole, isContactVerified, metric, newToken, optStr, sha256, trustAudit, validIds } from '../trust/common.ts';

export const COMMUNITY_TYPES = ['university', 'college', 'professional_organization', 'workplace', 'alumni_network', 'local_community'] as const;
export type CommunityType = (typeof COMMUNITY_TYPES)[number];
export const JOIN_METHODS = ['open', 'approval', 'code'] as const; // 'affiliation' joining no longer exists: a university is not a credential. Older communities that had it now ask an administrator to approve each request.
export type JoinMethod = (typeof JOIN_METHODS)[number];
/** A member count is shown only when the community opted in AND it has at least this many members, rounded to the nearest 5. */
export const COUNT_THRESHOLD = 10;
export const MAX_COMMUNITY_ADMINS = 10;
/** After a declined request the same person can ask again once this has passed, so administrators are not asked over and over. */
export const ASK_AGAIN_DAYS = 30;
export const approximateCount = (n: number, visible: boolean): number | null => (visible && n >= COUNT_THRESHOLD ? Math.round(n / 5) * 5 : null);

export interface CommunityView {
  id: string; name: string; type: CommunityType; location: string | null; description: string; membershipRules: string | null; status: string; verified: boolean;
  joinMethod: JoinMethod; institutionName: string | null; approximateMembers: number | null;
  membership: { status: 'pending' | 'active' | 'rejected' | 'removed' | 'left'; role: 'member' | 'admin'; showMembership: boolean; /** After a declined request: whether it may be asked again now. */ canAskAgain: boolean } | null;
  /** Why it is near the top, in a few words, from the viewer's own profile. Never says who else is in it. */ because: string | null;
  /** For its administrators only: how many people are waiting. */ waiting: number;
}
export interface ProposeInput { name: string; type: CommunityType; location?: string; description: string; membershipRules?: string; joinMethod: JoinMethod; institutionId?: string; memberCountVisible?: boolean }
export interface ManageView { community: CommunityView; pending: Array<{ memberRef: string; displayName: string; username: string | null }>; visibleMembers: Array<{ memberRef: string; displayName: string; username: string | null; role: string }>; memberCountVisible: boolean }
/** An opaque handle for a member within ONE community: administrators never receive user ids. */
const REF = `encode(sha256(convert_to(m.community_id::text || ':' || m.user_id::text, 'UTF8')), 'hex')`;

const SELECT = `SELECT c.id, c.name, c.type, c.location, c.description, c.membership_rules, c.status, c.is_verified, c.join_method, c.member_count_visible, i.name AS institution,
    (SELECT count(*)::int FROM community_members x WHERE x.community_id = c.id AND x.status = 'active') AS n, me.status AS my_status, me.role AS my_role, me.show_membership, (me.updated_at < now() - interval '${ASK_AGAIN_DAYS} days') AS ask_again,
    CASE WHEN me.role = 'admin' AND me.status = 'active' THEN (SELECT count(*)::int FROM community_members w WHERE w.community_id = c.id AND w.status = 'pending') ELSE 0 END AS waiting,
    (SELECT ui.name FROM profile_universities pu JOIN institutions ui ON ui.id = pu.institution_id WHERE pu.user_id = $1 AND position(lower(ui.name) in lower(c.name || ' ' || c.description)) > 0 LIMIT 1) AS my_university,
    (SELECT v.location_text FROM users v WHERE v.id = $1 AND c.location IS NOT NULL AND length(btrim(v.location_text)) > 2 AND (position(lower(btrim(split_part(v.location_text, ',', 1))) in lower(c.location)) > 0)) AS my_place
  FROM communities c LEFT JOIN institutions i ON i.id = c.institution_id LEFT JOIN community_members me ON me.community_id = c.id AND me.user_id = $1`;
const view = (r: Record<string, unknown>): CommunityView => ({
  id: asStr(r.id), name: asStr(r.name), type: asStr(r.type) as CommunityType, location: optStr(r.location), description: asStr(r.description), membershipRules: optStr(r.membership_rules),
  status: asStr(r.status), verified: r.is_verified === true, joinMethod: asStr(r.join_method) as JoinMethod, institutionName: optStr(r.institution),
  approximateMembers: approximateCount(Number(r.n), r.member_count_visible === true),
  membership: r.my_status === null ? null : { status: asStr(r.my_status) as 'active', role: asStr(r.my_role) as 'member', showMembership: r.show_membership === true, canAskAgain: r.my_status !== 'rejected' || r.ask_again === true },
  because: r.my_status === 'active' || r.my_status === 'pending' ? null : optStr(r.my_university) ? 'About your university' : optStr(r.my_place) ? 'In your area' : null, waiting: Number(r.waiting ?? 0),
});

export class CommunityService extends BaseService {
  private readonly requireContact: boolean;
  constructor(pool: SocialPool, o: { logger?: Logger; requireVerifiedContact?: boolean } = {}) { super(pool, o.logger); this.requireContact = o.requireVerifiedContact ?? false; }

  /** Approved communities, plus the caller's own proposals and memberships. */
  async discover(userId: string, o: { q?: string; type?: CommunityType; mine?: boolean } = {}): Promise<Out<CommunityView[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('community.discover', async () => {
      const { rows } = await this.pool.query(`${SELECT}
        WHERE (c.status = 'approved' OR (me.role = 'admin' AND c.created_by = $1))
          AND ($2 = '' OR position(lower($2) in lower(c.name || ' ' || c.description || ' ' || coalesce(c.location, ''))) > 0) AND ($3::text IS NULL OR c.type = $3)
          AND (NOT $4::boolean OR me.status IN ('active','pending'))
        ORDER BY (me.status IN ('active','pending')) IS TRUE DESC, ((SELECT 1 FROM profile_universities pu JOIN institutions ui ON ui.id = pu.institution_id WHERE pu.user_id = $1 AND position(lower(ui.name) in lower(c.name || ' ' || c.description)) > 0 LIMIT 1) IS NOT NULL) DESC,
          (c.location IS NOT NULL AND EXISTS (SELECT 1 FROM users v WHERE v.id = $1 AND length(btrim(v.location_text)) > 2 AND position(lower(btrim(split_part(v.location_text, ',', 1))) in lower(c.location)) > 0)) DESC, c.is_verified DESC, lower(c.name) LIMIT 50`, [userId, o.q ?? '', o.type ?? null, o.mine === true]); // yours first, then what fits your own profile, then by name: never by size
      return ok(rows.map(view));
    });
  }

  private async one(c: PgQueryable, userId: string, id: string): Promise<CommunityView | null> {
    const { rows } = await c.query(`${SELECT} WHERE c.id = $2`, [userId, id]);
    return rows[0] ? view(rows[0]) : null;
  }

  async propose(userId: string, p: ProposeInput): Promise<Out<{ community: CommunityView; joinCode: string | null }>> {
    if (!validIds(userId) || (p.institutionId !== undefined && !validIds(p.institutionId))) return fail('NOT_FOUND');
    if (p.institutionId !== undefined) return fail('INVALID_INPUT');
    return this.tx<{ community: CommunityView; joinCode: string | null }>('community.propose', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`community:${userId}`]);
      if (this.requireContact && !(await isContactVerified(c, userId))) return fail('CONTACT_NOT_VERIFIED');
      const n = await c.query(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE created_at > now() - interval '30 days')::int AS month FROM communities WHERE created_by = $1`, [userId]);
      if (Number(n.rows[0]!.pending) >= 3 || Number(n.rows[0]!.month) >= 5) return fail('QUOTA_EXCEEDED');
      const code = p.joinMethod === 'code' ? newToken() : null;
      const r = await c.query(`INSERT INTO communities (name, type, location, description, membership_rules, join_method, institution_id, join_code_hash, member_count_visible, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [p.name, p.type, p.location ?? null, p.description, p.membershipRules ?? null, p.joinMethod, p.institutionId ?? null, code ? sha256(code) : null, p.memberCountVisible ?? false, userId]);
      const id = asStr(r.rows[0]!.id);
      await c.query(`INSERT INTO community_members (community_id, user_id, role, status, joined_at) VALUES ($1,$2,'admin','active', now())`, [id, userId]);
      await trustAudit(c, 'community_proposed', userId, 'community', id);
      return ok({ community: (await this.one(c, userId, id))!, joinCode: code });
    }, fail('ALREADY_EXISTS'));
  }

  async join(userId: string, id: string, o: { code?: string; showMembership?: boolean } = {}): Promise<Out<CommunityView>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<CommunityView>('community.join', async (c) => {
      const r = await c.query(`SELECT join_method, join_code_hash, institution_id FROM communities WHERE id = $1 AND status = 'approved' FOR SHARE`, [id]);
      const k = r.rows[0];
      if (!k) return fail('NOT_FOUND');
      const cur = await c.query(`SELECT status, updated_at > now() - interval '${ASK_AGAIN_DAYS} days' AS recent FROM community_members WHERE community_id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
      const was = cur.rows[0] ? asStr(cur.rows[0].status) : null;
      if (was === 'removed') return fail('FORBIDDEN');
      if (was === 'rejected' && cur.rows[0]!.recent === true) return fail('COOLDOWN');
      if (was === 'active' || was === 'pending') return ok((await this.one(c, userId, id))!);
      if (k.join_method === 'code' && (!o.code || sha256(o.code) !== k.join_code_hash)) return fail('CODE_INVALID');
      const status = k.join_method === 'approval' || k.join_method === 'affiliation' ? 'pending' : 'active';
      await c.query(`INSERT INTO community_members (community_id, user_id, status, show_membership, joined_at) VALUES ($1,$2,$3,$4, CASE WHEN $3 = 'active' THEN now() END)
        ON CONFLICT (community_id, user_id) DO UPDATE SET status = EXCLUDED.status, role = 'member', show_membership = EXCLUDED.show_membership, joined_at = EXCLUDED.joined_at, updated_at = now()`,
        [id, userId, status, o.showMembership ?? false]);
      if (status === 'active') await metric(c, 'community_joined');
      else for (const a of (await c.query(`SELECT user_id FROM community_members WHERE community_id = $1 AND role = 'admin' AND status = 'active'`, [id])).rows) await notify(c, 'community_request', asStr(a.user_id), id); // someone has to know, or the request waits for ever
      return ok((await this.one(c, userId, id))!);
    });
  }

  async leave(userId: string, id: string): Promise<Out<{ left: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ left: true }>('community.leave', async (c) => {
      await c.query(`SELECT 1 FROM communities WHERE id = $1 FOR UPDATE`, [id]); // serialises the last-administrator rule
      const cur = await c.query(`SELECT status, role FROM community_members WHERE community_id = $1 AND user_id = $2`, [id, userId]);
      if (!cur.rows[0]) return fail('NOT_FOUND');
      if (cur.rows[0].status === 'removed') return fail('INVALID_STATE'); // leaving must not launder a removal into "left"
      if (cur.rows[0].role === 'admin') {
        const others = await c.query(`SELECT 1 FROM community_members WHERE community_id = $1 AND user_id <> $2 AND role = 'admin' AND status = 'active'`, [id, userId]);
        if (!others.rows[0]) return fail('INVALID_STATE');
      }
      await c.query(`UPDATE community_members SET status = 'left', role = 'member', show_membership = false, updated_at = now() WHERE community_id = $1 AND user_id = $2`, [id, userId]);
      return ok({ left: true as const });
    });
  }

  async setShow(userId: string, id: string, show: boolean): Promise<Out<{ showMembership: boolean }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ showMembership: boolean }>('community.show', async (c) => {
      const r = await c.query(`UPDATE community_members SET show_membership = $3, updated_at = now() WHERE community_id = $1 AND user_id = $2 AND status = 'active' RETURNING user_id`, [id, userId, show]);
      return r.rows[0] ? ok({ showMembership: show }) : fail('NOT_FOUND');
    });
  }

  private async isAdmin(c: PgQueryable, userId: string, id: string): Promise<boolean> {
    const r = await c.query(`SELECT 1 FROM community_members m JOIN communities k ON k.id = m.community_id AND k.status = 'approved' WHERE m.community_id = $1 AND m.user_id = $2 AND m.role = 'admin' AND m.status = 'active'`, [id, userId]);
    return r.rows.length > 0;
  }

  /** Administrators see people asking to join, and members who chose to show their membership. Nothing about anyone's activity or connections. */
  async manage(userId: string, id: string): Promise<Out<ManageView>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.guard('community.manage', async () => {
      if (!(await this.isAdmin(this.pool, userId, id))) return fail('NOT_FOUND');
      const q = (where: string) => this.pool.query(`SELECT ${REF} AS ref, u.display_name, u.username, m.role FROM community_members m JOIN users u ON u.id = m.user_id WHERE m.community_id = $1 AND ${where} ORDER BY lower(u.display_name) LIMIT 200`, [id]);
      const [pending, visible, flag, community] = await Promise.all([
        q(`m.status = 'pending'`), q(`m.status = 'active' AND (m.show_membership OR m.role = 'admin')`),
        this.pool.query(`SELECT member_count_visible FROM communities WHERE id = $1`, [id]), this.one(this.pool, userId, id)]);
      const person = (r: Record<string, unknown>) => ({ memberRef: asStr(r.ref), displayName: asStr(r.display_name), username: optStr(r.username) });
      return ok({ community: community!, pending: pending.rows.map(person), visibleMembers: visible.rows.map((r) => ({ ...person(r), role: asStr(r.role) })), memberCountVisible: flag.rows[0]!.member_count_visible === true });
    });
  }

  async decideMember(userId: string, id: string, memberRef: string, decision: 'approve' | 'reject' | 'remove' | 'make_admin'): Promise<Out<{ status: string }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: string }>('community.member', async (c) => {
      await c.query(`SELECT 1 FROM communities WHERE id = $1 FOR UPDATE`, [id]); // serialises administrator changes
      if (!(await this.isAdmin(c, userId, id))) return fail('NOT_FOUND');
      const cur = await c.query(`SELECT m.user_id, m.status, m.role, m.show_membership FROM community_members m WHERE m.community_id = $1 AND ${REF} = $2 FOR UPDATE`, [id, memberRef]);
      const m = cur.rows[0];
      if (!m) return fail('NOT_FOUND');
      if (m.user_id === userId || m.role === 'admin') return fail('FORBIDDEN');
      if (decision === 'make_admin') return this.appoint(c, userId, id, asStr(m.user_id), m.status === 'active' && m.show_membership === true);
      if (decision === 'remove' ? m.status !== 'active' : m.status !== 'pending') return fail('INVALID_STATE');
      const to = decision === 'approve' ? 'active' : decision === 'reject' ? 'rejected' : 'removed';
      await c.query(`UPDATE community_members SET status = $3, joined_at = CASE WHEN $3 = 'active' THEN now() ELSE joined_at END, updated_at = now() WHERE community_id = $1 AND user_id = $2`, [id, m.user_id, to]);
      if (to === 'active') await metric(c, 'community_joined');
      if (to !== 'removed') await notify(c, to === 'active' ? 'community_approved' : 'community_declined', asStr(m.user_id), id);
      await trustAudit(c, `community_member_${decision}`, userId, 'community', id);
      return ok({ status: to });
    });
  }

  /** Only an active member who chose to be listed can be appointed. Administrators cannot demote each other: each can only step down. */
  private async appoint(c: PgQueryable, actorId: string, id: string, targetId: string, listed: boolean): Promise<Out<{ status: string }>> {
    if (!listed) return fail('INVALID_STATE');
    const ok_ = await c.query(`SELECT 1 FROM users u WHERE u.id = $2 AND u.account_status = 'active'
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_user_id = $1 AND b.blocked_user_id = $2) OR (b.blocker_user_id = $2 AND b.blocked_user_id = $1))`, [actorId, targetId]);
    if (!ok_.rows[0] || (await hasRestriction(c, targetId, HIDDEN_KINDS))) return fail('NOT_ELIGIBLE'); // one answer: never reveals a block or a restriction
    const n = await c.query(`SELECT count(*)::int AS n FROM community_members WHERE community_id = $1 AND role = 'admin' AND status = 'active'`, [id]);
    if (Number(n.rows[0]!.n) >= MAX_COMMUNITY_ADMINS) return fail('QUOTA_EXCEEDED');
    await c.query(`UPDATE community_members SET role = 'admin', updated_at = now() WHERE community_id = $1 AND user_id = $2`, [id, targetId]);
    await trustAudit(c, 'community_admin_appointed', actorId, 'community', id, { user: targetId });
    return ok({ status: 'active' });
  }

  /** Give up the administrator role and stay a member. The last administrator cannot. */
  async stepDown(userId: string, id: string): Promise<Out<{ role: 'member' }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ role: 'member' }>('community.stepDown', async (c) => {
      await c.query(`SELECT 1 FROM communities WHERE id = $1 FOR UPDATE`, [id]);
      if (!(await this.isAdmin(c, userId, id))) return fail('NOT_FOUND');
      const others = await c.query(`SELECT 1 FROM community_members WHERE community_id = $1 AND user_id <> $2 AND role = 'admin' AND status = 'active'`, [id, userId]);
      if (!others.rows[0]) return fail('INVALID_STATE');
      await c.query(`UPDATE community_members SET role = 'member', updated_at = now() WHERE community_id = $1 AND user_id = $2`, [id, userId]);
      await trustAudit(c, 'community_admin_stepped_down', userId, 'community', id);
      return ok({ role: 'member' as const });
    });
  }

  async update(userId: string, id: string, p: { description?: string; membershipRules?: string; memberCountVisible?: boolean; rotateCode?: boolean }): Promise<Out<{ joinCode: string | null }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ joinCode: string | null }>('community.update', async (c) => {
      if (!(await this.isAdmin(c, userId, id))) return fail('NOT_FOUND');
      const k = await c.query(`SELECT join_method FROM communities WHERE id = $1 FOR UPDATE`, [id]);
      if (p.rotateCode && k.rows[0]!.join_method !== 'code') return fail('INVALID_STATE');
      const code = p.rotateCode ? newToken() : null;
      await c.query(`UPDATE communities SET description = coalesce($2, description), membership_rules = coalesce($3, membership_rules), member_count_visible = coalesce($4, member_count_visible), join_code_hash = coalesce($5, join_code_hash) WHERE id = $1`,
        [id, p.description ?? null, p.membershipRules ?? null, p.memberCountVisible ?? null, code ? sha256(code) : null]);
      await trustAudit(c, 'community_updated', userId, 'community', id);
      return ok({ joinCode: code });
    });
  }

  // ------------------------------------------------------------------ staff
  async pending(actorId: string): Promise<Out<CommunityView[]>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('community.pending', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`${SELECT} WHERE c.status IN ('pending','approved','suspended') ORDER BY (c.status <> 'pending'), c.created_at LIMIT 100`, [actorId]);
      return ok(rows.map(view));
    });
  }

  async decide(actorId: string, id: string, status: 'approved' | 'rejected' | 'suspended', verified: boolean): Promise<Out<{ status: string; verified: boolean }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: string; verified: boolean }>('community.decide', async (c) => {
      if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
      const v = status === 'approved' && verified;
      const r = await c.query(`UPDATE communities SET status = $2, is_verified = $3 WHERE id = $1 AND status <> 'rejected' RETURNING id`, [id, status, v]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      await trustAudit(c, `community_${status}`, actorId, 'community', id, { verified: v });
      return ok({ status, verified: v });
    }, fail('ALREADY_EXISTS'));
  }
}
