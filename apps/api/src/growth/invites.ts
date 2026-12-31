// Invitation links. The token is random, shown once to whoever created it, stored only as SHA-256, expiring, use-limited and revocable.
// Redeeming a link NEVER creates a trusted relationship: at most a pending connection that the link's owner must still confirm.
// Unknown, expired, revoked, used-up and "owner unavailable" links all give one identical answer.
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import type { RelationshipTypeName } from '../contracts/index.ts';
import type { ConnectionService } from '../social/connections.ts';
import { asStr, fail, ok, TxAbort, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, iso, isContactVerified, metric, newToken, optStr, sha256, trustAudit, validIds, TOKEN_RE } from '../trust/common.ts';

export const MAX_ACTIVE_LINKS = 10, MAX_LINKS_PER_DAY = 20, DEFAULT_LINK_DAYS = 7;
/** The public half of a personal link: the link's id, 22 characters. It shows who invites and nothing else; answering needs the token, which stays after the #. */
export const inviteRef = (id: string): string => Buffer.from(id.replace(/-/g, ''), 'hex').toString('base64url');
export const refToId = (ref: string): string | null => {
  if (!/^[A-Za-z0-9_-]{22}$/.test(ref)) return null; const h = Buffer.from(ref, 'base64url').toString('hex');
  return h.length === 32 ? `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` : null;
};
/** `page` is the inviter's own page on the website: /@name/ref#token. The part after # never reaches a server or its logs. Null without a username. */
export const invitePaths = (token: string, from?: { id: string; username: string | null }) => ({ web: `#/join/${token}`, app: `olora://join/${token}`, page: from?.username ? `@${from.username}/${inviteRef(from.id)}#${token}` : null });

export interface CreatedLink { id: string; token: string; paths: { web: string; app: string; page: string | null }; expiresAt: string; maxUses: number }
export interface LinkView { id: string; kind: 'personal' | 'offnet'; maxUses: number; useCount: number; joinedAsNewMember: number; createdAt: string; expiresAt: string; status: 'active' | 'expired' | 'revoked' | 'used' }
/** What an inviter shows through their own link. They are told so when they create it. */
export interface InviteCard { displayName: string; username: string | null; headline: string | null; avatarUrl: string | null }
export interface LinkPreview { kind: 'personal' | 'offnet'; invitedBy: string; inviter: InviteCard | null; requestedBy: string | null; expiresAt: string; yourResponse: 'accepted' | 'declined' | null; ownLink: boolean }
export interface RedeemInput { token: string; decision: 'accept' | 'decline'; relationshipType?: RelationshipTypeName; knowsInviter?: boolean; makeDiscoverable?: boolean }
export interface Redeemed { outcome: 'accepted' | 'declined'; connection: 'pending' | 'existing' | 'none' }

/** Insert a link row inside the caller's transaction. */
export async function insertLink(c: PgQueryable, ownerId: string, kind: 'personal' | 'offnet', offnetId: string | null, maxUses: number, days: number): Promise<CreatedLink> {
  const token = newToken();
  const r = await c.query(`INSERT INTO invite_links (owner_id, kind, offnet_id, token_hash, max_uses, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6::int)) RETURNING id, expires_at`,
    [ownerId, kind, offnetId, sha256(token), maxUses, days]);
  await metric(c, 'invite_created');
  await trustAudit(c, 'invite_created', ownerId, 'invite', asStr(r.rows[0]!.id), { kind });
  const id = asStr(r.rows[0]!.id), me = kind === 'personal' ? (await c.query('SELECT username FROM users WHERE id = $1', [ownerId])).rows[0] : undefined;
  return { id, token, paths: invitePaths(token, { id, username: optStr(me?.username) }), expiresAt: iso(r.rows[0]!.expires_at)!, maxUses };
}

const cardOf = (r: Record<string, unknown>): InviteCard => ({ displayName: asStr(r.owner_name), username: optStr(r.owner_username), headline: optStr(r.owner_headline), avatarUrl: optStr(r.owner_avatar) });

export class InviteService extends BaseService {
  private readonly connections: ConnectionService;
  private readonly requireContact: boolean;
  constructor(pool: SocialPool, connections: ConnectionService, o: { logger?: Logger; requireVerifiedContact?: boolean } = {}) {
    super(pool, o.logger); this.connections = connections; this.requireContact = o.requireVerifiedContact ?? false;
  }

  async create(userId: string, input: { maxUses?: number; expiresInDays?: number }): Promise<Out<CreatedLink>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<CreatedLink>('invite.create', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`invite:${userId}`]);
      if (this.requireContact && !(await isContactVerified(c, userId))) return fail('CONTACT_NOT_VERIFIED');
      const q = await c.query(`SELECT count(*) FILTER (WHERE revoked_at IS NULL AND expires_at > now() AND use_count < max_uses)::int AS active,
          count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS day FROM invite_links WHERE owner_id = $1 AND kind = 'personal'`, [userId]);
      if (Number(q.rows[0]!.active) >= MAX_ACTIVE_LINKS || Number(q.rows[0]!.day) >= MAX_LINKS_PER_DAY) return fail('QUOTA_EXCEEDED');
      return ok(await insertLink(c, userId, 'personal', null, input.maxUses ?? 1, input.expiresInDays ?? DEFAULT_LINK_DAYS));
    });
  }

  async list(userId: string): Promise<Out<LinkView[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('invite.list', async () => {
      const { rows } = await this.pool.query(
        `SELECT l.id, l.kind, l.max_uses, l.use_count, l.created_at, l.expires_at,
                CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.use_count >= l.max_uses THEN 'used' WHEN l.expires_at <= now() THEN 'expired' ELSE 'active' END AS status,
                (SELECT count(*)::int FROM invite_redemptions r WHERE r.invite_id = l.id AND r.outcome = 'accepted' AND r.new_account) AS joined
           FROM invite_links l WHERE l.owner_id = $1 AND l.kind = 'personal' ORDER BY l.created_at DESC LIMIT 100`, [userId]);
      return ok(rows.map((r) => ({ id: asStr(r.id), kind: asStr(r.kind) as 'personal', maxUses: Number(r.max_uses), useCount: Number(r.use_count), joinedAsNewMember: Number(r.joined),
        createdAt: iso(r.created_at)!, expiresAt: iso(r.expires_at)!, status: asStr(r.status) as LinkView['status'] })));
    });
  }

  async revoke(userId: string, id: string): Promise<Out<{ revoked: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ revoked: true }>('invite.revoke', async (c) => {
      const r = await c.query(`UPDATE invite_links SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1 AND owner_id = $2 RETURNING id`, [id, userId]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      await trustAudit(c, 'invite_revoked', userId, 'invite', id);
      return ok({ revoked: true as const });
    });
  }

  /** The live link for a token, or the caller's own earlier response to it (so a retry after success still answers). */
  private async find(c: PgQueryable, token: string, viewerId: string | null, lock: boolean): Promise<Record<string, unknown> | null> {
    if (!TOKEN_RE.test(token)) return null;
    const { rows } = await c.query(
      `SELECT l.id, l.owner_id, l.kind, l.offnet_id, l.created_at, l.expires_at, l.max_uses, l.use_count, o.display_name AS owner_name, o.username AS owner_username, o.headline AS owner_headline, o.avatar_url AS owner_avatar,
              mine.outcome AS my_outcome,
              (l.revoked_at IS NULL AND l.expires_at > now() AND l.use_count < l.max_uses
               AND o.account_status = 'active' AND NOT wcim_has_restriction(o.id, ARRAY['suspend_temporary','suspend_permanent','suspend_introductions','restrict_profile'])
               AND (l.kind <> 'offnet' OR EXISTS (SELECT 1 FROM offnet_requests q WHERE q.id = l.offnet_id AND q.status = 'connector_accepted' AND q.expires_at > now()
                                             AND NOT wcim_users_blocked(q.requester_id, q.connector_id)))
               AND ($2::uuid IS NULL OR NOT wcim_users_blocked(l.owner_id, $2::uuid))) AS live
         FROM invite_links l JOIN users o ON o.id = l.owner_id
         LEFT JOIN invite_redemptions mine ON mine.invite_id = l.id AND mine.user_id = $2::uuid
        WHERE l.token_hash = $1${lock ? ' FOR UPDATE OF l' : ''}`, [sha256(token), viewerId]);
    const r = rows[0];
    return r && (r.live === true || r.my_outcome !== null) ? r : null;
  }

  /** What the holder of a link may see. Anonymous: only who sent it. */
  async preview(token: string, viewerId: string | null): Promise<Out<LinkPreview>> {
    return this.guard('invite.preview', async () => {
      const l = await this.find(this.pool, token, viewerId, false);
      if (!l) return fail('NOT_FOUND');
      let requestedBy: string | null = null;
      if (l.kind === 'offnet' && viewerId && l.owner_id !== viewerId) {
        const q = await this.pool.query(`SELECT u.display_name FROM offnet_requests q JOIN users u ON u.id = q.requester_id WHERE q.id = $1 AND NOT wcim_users_blocked(q.requester_id, $2::uuid)`, [l.offnet_id, viewerId]);
        if (!q.rows[0]) return fail('NOT_FOUND');
        requestedBy = asStr(q.rows[0].display_name);
      }
      return ok({ kind: asStr(l.kind) as LinkPreview['kind'], invitedBy: asStr(l.owner_name), inviter: l.kind === 'personal' ? cardOf(l) : null, requestedBy, expiresAt: iso(l.expires_at)!,
        yourResponse: optStr(l.my_outcome) as LinkPreview['yourResponse'], ownLink: viewerId !== null && l.owner_id === viewerId });
    });
  }

  /** The inviter's card for the website page and the preview in a chat: by the public half only. Live personal links only; anything else looks the same as unknown. */
  async card(ref: string): Promise<Out<InviteCard>> {
    const id = refToId(ref); if (!id) return fail('NOT_FOUND');
    return this.guard('invite.card', async () => {
      const { rows } = await this.pool.query(
        `SELECT o.display_name AS owner_name, o.username AS owner_username, o.headline AS owner_headline, o.avatar_url AS owner_avatar
           FROM invite_links l JOIN users o ON o.id = l.owner_id
          WHERE l.id = $1 AND l.kind = 'personal' AND l.revoked_at IS NULL AND l.expires_at > now() AND l.use_count < l.max_uses AND o.account_status = 'active'
            AND NOT wcim_has_restriction(o.id, ARRAY['suspend_temporary','suspend_permanent','suspend_introductions','restrict_profile'])`, [id]);
      return rows[0] ? ok(cardOf(rows[0])) : fail('NOT_FOUND');
    });
  }

  /** Decline without an account. Only an off-network link has something to close; the answer is the same either way. */
  async declineAnonymous(token: string): Promise<Out<{ declined: true }>> {
    return this.tx<{ declined: true }>('invite.decline', async (c) => {
      const l = await this.find(c, token, null, true);
      if (!l) return fail('NOT_FOUND');
      if (l.kind === 'offnet') await closeByTarget(c, asStr(l.offnet_id));
      return ok({ declined: true as const });
    });
  }

  async redeem(userId: string, input: RedeemInput): Promise<Out<Redeemed>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<Redeemed>('invite.redeem', async (c) => {
      const l = await this.find(c, input.token, userId, true);
      if (!l) return fail('NOT_FOUND');
      const ownerId = asStr(l.owner_id);
      if (ownerId === userId) return fail('INVALID_STATE');
      if (l.my_outcome !== null) { // replay: report what already happened, change nothing
        return l.my_outcome === (input.decision === 'accept' ? 'accepted' : 'declined') ? ok({ outcome: l.my_outcome as Redeemed['outcome'], connection: 'none' }) : fail('INVALID_STATE');
      }
      let request: Record<string, unknown> | null = null;
      if (l.kind === 'offnet') {
        const q = await c.query(`SELECT id, requester_id, connector_id FROM offnet_requests WHERE id = $1 AND status = 'connector_accepted' FOR UPDATE`, [l.offnet_id]);
        request = q.rows[0] ?? null;
        if (!request || request.requester_id === userId) return fail('NOT_FOUND');
        const blocked = await c.query(`SELECT wcim_users_blocked($1::uuid, $2::uuid) AS b`, [request.requester_id, userId]);
        if (blocked.rows[0]!.b === true) return fail('NOT_FOUND');
      }
      const me = await c.query(`SELECT created_at >= $2::timestamptz AS fresh FROM users WHERE id = $1 AND account_status = 'active' FOR UPDATE`, [userId, l.created_at]);
      if (!me.rows[0]) return fail('NOT_FOUND');
      const accepted = input.decision === 'accept';
      // A signed-in "no" on a personal link is recorded but does not use it up for the person it was really meant for.
      await c.query(`INSERT INTO invite_redemptions (invite_id, user_id, outcome, new_account) VALUES ($1,$2,$3,$4)`, [l.id, userId, accepted ? 'accepted' : 'declined', me.rows[0].fresh === true]);
      if (!accepted) {
        if (request) await closeByTarget(c, asStr(request.id));
        return ok({ outcome: 'declined', connection: 'none' });
      }
      await c.query(`UPDATE invite_links SET use_count = use_count + 1 WHERE id = $1`, [l.id]);
      if (request) {
        if (input.makeDiscoverable) await c.query(`UPDATE users SET discoverable = true WHERE id = $1`, [userId]);
        await c.query(`UPDATE offnet_requests SET status = 'target_joined', target_user_id = $2 WHERE id = $1`, [request.id, userId]);
      }
      await metric(c, 'invite_accepted');
      let connection: Redeemed['connection'] = 'none';
      // Personal link: the person opened someone's invitation and said "connect". Off-network: only if they say they know the connector.
      if (l.kind === 'personal' ? input.knowsInviter !== false : input.knowsInviter === true) {
        const made = await this.connections.createPendingOn(c, userId, ownerId, input.relationshipType ?? 'acquaintance', null);
        if (made.ok) connection = 'pending';
        else if (made.code === 'ALREADY_CONNECTED') connection = 'existing';
        else throw new TxAbort(fail(made.code)); // undo the use and the redemption too
      }
      return ok({ outcome: 'accepted', connection });
    });
  }
}

/** The invited person said no: close the request, forget what was written about them, and kill the link. */
export async function closeByTarget(c: PgQueryable, offnetId: string): Promise<void> {
  const r = await c.query(`UPDATE offnet_requests SET status = 'target_declined', closed_at = now(), target_name = NULL, target_context = NULL, message = NULL
     WHERE id = $1 AND closed_at IS NULL RETURNING requester_id, connector_id`, [offnetId]);
  await c.query(`UPDATE invite_links SET revoked_at = coalesce(revoked_at, now()) WHERE offnet_id = $1`, [offnetId]);
  if (r.rows[0]) await trustAudit(c, 'offnet_target_declined', null, 'offnet', offnetId);
}
