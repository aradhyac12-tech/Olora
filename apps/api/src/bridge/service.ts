// OLOra Bridge: private one-to-one conversations and small activity proposals.
// Rules that hold everywhere here:
//  - the caller never names a person: a conversation is opened from a connection or an accepted introduction the database ties to them;
//  - every read and write checks that the caller is one of the two; anything else is NOT_FOUND;
//  - who may still write is wcim_chat_basis() (migration 0066), re-checked under locks on every write;
//  - message text goes into `messages` (and, only when reported, `report_messages`) and nowhere else: not logs, audit, notices or metrics.
import type { PgQueryable } from '../graph/pgStore.ts';
import { CHAT_EVENTS, notify } from '../account/events.ts';
import type { OpenConversationInput, ProposalAnswer, ProposalInput } from '../contracts/index.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { lockPairsShared, lockRelationshipsShared, lockUsersShared } from '../social/locks.ts';
import { BaseService, iso, metric, optStr, trustAudit, validIds } from '../trust/common.ts';
import type { Logger } from '../introductions/logger.ts';

type Row = Record<string, unknown>;
export type Basis = 'connection' | 'introduction';
export interface ConversationView {
  id: string;
  with: { displayName: string; username: string | null; avatarUrl: string | null };
  /** Why the two can talk; null = the conversation is closed to new messages (the history stays). */
  basis: Basis | null;
  canSend: boolean;
  introducedBy: string | null;
  unread: number;
  muted: boolean;
  lastMessage: { text: string; mine: boolean; at: string } | null;
  /** Plans waiting for an answer or still ahead. */
  openPlans: number;
}
export interface MessageView { id: string; mine: boolean; body: string; at: string; clientId: string | null }
export interface ProposalView {
  id: string; activity: string; customLabel: string | null; startsAt: string; timeZone: string; venue: string | null; note: string | null;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired'; revision: number; proposedByMe: boolean;
  /** What the caller may do now. Decided here, so the screen never has to guess. */
  can: Array<'accept' | 'decline' | 'counter' | 'cancel' | 'met'>;
  waitingForMe: boolean;
  met: { mine: boolean | null; both: boolean };
  createdAt: string;
}
export interface Starter { text: string }
export interface Thread { conversation: ConversationView; messages: MessageView[]; proposals: ProposalView[]; starters: Starter[]; hasMore: boolean; readUpTo: string }

export interface BridgeLimits { perMinute: number; beforeFirstReply: number; sameTextConversations: number; openProposals: number; conversationsPerDay: number; proposalsPerDay: number }
export const BRIDGE_LIMITS: BridgeLimits = { perMinute: 30, beforeFirstReply: 5, sameTextConversations: 5, openProposals: 3, conversationsPerDay: 40, proposalsPerDay: 20 };
const PAGE = 30, AFTER_PAGE = 100, PENDING_DAYS = 14, MAX_AHEAD_DAYS = 120, MIN_AHEAD_MS = 5 * 60_000;

interface Pair { id: string; lo: string; hi: string; other: string }

export class BridgeService extends BaseService {
  private readonly lim: BridgeLimits;
  constructor(pool: SocialPool, o: { logger?: Logger; limits?: Partial<BridgeLimits> } = {}) { super(pool, o.logger); this.lim = { ...BRIDGE_LIMITS, ...o.limits }; }

  // ------------------------------------------------------------------ shared
  private async pair(c: PgQueryable, userId: string, conversationId: string): Promise<Pair | null> {
    const { rows } = await c.query(`SELECT id, user_lo, user_hi FROM conversations WHERE id = $1 AND $2::uuid IN (user_lo, user_hi)`, [conversationId, userId]);
    const r = rows[0];
    if (!r) return null;
    const lo = asStr(r.user_lo), hi = asStr(r.user_hi);
    return { id: asStr(r.id), lo, hi, other: lo === userId ? hi : lo };
  }
  /** Same order as every other writer (social/locks.ts), then the conversation row: a block or a removal cannot slip between the check and the write. */
  private async lockPair(c: PgQueryable, a: string, b: string): Promise<void> {
    await lockPairsShared(c, [a, b]);
    await lockUsersShared(c, [a, b]);
    await lockRelationshipsShared(c, [[a, b]]);
  }
  private async lockConversation(c: PgQueryable, p: Pair): Promise<void> {
    await this.lockPair(c, p.lo, p.hi);
    await c.query(`SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE`, [p.id]);
  }
  private async basis(c: PgQueryable, a: string, b: string): Promise<Basis | null> {
    const { rows } = await c.query(`SELECT wcim_chat_basis($1::uuid, $2::uuid) AS b`, [a, b]);
    return rows[0]?.b ? (asStr(rows[0].b) as Basis) : null;
  }
  private async abuse(c: PgQueryable, userId: string, what: 'chat_rate_limited' | 'chat_flood_refused' | 'chat_repeat_refused', conversationId: string | null): Promise<void> {
    await trustAudit(c, what, userId, 'conversation', conversationId);
  }
  /** A notice to the other person, unless they muted this conversation. */
  private async tell(c: PgQueryable, event: (typeof CHAT_EVENTS)[number], p: Pair): Promise<void> {
    const { rows } = await c.query(`SELECT muted FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2`, [p.id, p.other]);
    if (rows[0]?.muted !== true) await notify(c, event, p.other, p.id);
  }

  // ------------------------------------------------------------------ conversations
  /** Opens (or returns) the one conversation of a pair. */
  async open(userId: string, input: OpenConversationInput): Promise<Out<{ conversation: ConversationView; created: boolean }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ conversation: ConversationView; created: boolean }>('chat.open', async (c) => {
      let other: string, introducedAt: unknown = null, introducedBy: string | null = null;
      if ('connectionId' in input) {
        const r = await c.query(`SELECT CASE WHEN source_user_id = $1::uuid THEN target_user_id ELSE source_user_id END AS other FROM relationships
          WHERE id = $2 AND $1::uuid IN (source_user_id, target_user_id) AND direction = 'mutual' AND verification_status = 'confirmed'`, [userId, input.connectionId]);
        if (!r.rows[0]) return fail('NOT_FOUND');
        other = asStr(r.rows[0].other);
      } else {
        // Only the two people introduced. The connector is deliberately not matched.
        const r = await c.query(`SELECT requester_id, target_id, connector_id, decided_at FROM introduction_requests
          WHERE id = $1 AND status = 'accepted' AND $2::uuid IN (requester_id, target_id)`, [input.introductionId, userId]);
        if (!r.rows[0]) return fail('NOT_FOUND');
        other = asStr(r.rows[0].requester_id) === userId ? asStr(r.rows[0].target_id) : asStr(r.rows[0].requester_id);
        introducedAt = r.rows[0].decided_at; introducedBy = asStr(r.rows[0].connector_id);
      }
      await this.lockPair(c, userId, other);
      const [lo, hi] = userId < other ? [userId, other] : [other, userId];
      const existing = await c.query(`SELECT id FROM conversations WHERE user_lo = $1 AND user_hi = $2`, [lo, hi]);
      const basis = await this.basis(c, userId, other);
      // A closed pair keeps its history readable, but nothing new is started.
      if (!basis && !existing.rows[0]) return fail('NOT_ELIGIBLE');
      let created = false;
      if (!existing.rows[0]) {
        const n = await c.query(`SELECT count(*)::int AS n FROM trust_audit_events WHERE actor_id = $1 AND event_type = 'conversation_opened' AND created_at > now() - interval '1 day'`, [userId]);
        if (Number(n.rows[0]!.n) >= this.lim.conversationsPerDay) return fail('QUOTA_EXCEEDED');
      }
      const ins = await c.query(`INSERT INTO conversations (user_lo, user_hi) VALUES ($1,$2) ON CONFLICT (user_lo, user_hi) DO NOTHING RETURNING id`, [lo, hi]);
      let id: string;
      if (ins.rows[0]) {
        id = asStr(ins.rows[0].id); created = true;
        await c.query(`INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1,$2), ($1,$3)`, [id, lo, hi]);
        await trustAudit(c, 'conversation_opened', userId, 'conversation', id);
        await metric(c, 'conversation_created');
        if (introducedAt) await metric(c, 'conversation_from_introduction');
      } else {
        id = asStr((await c.query(`SELECT id FROM conversations WHERE user_lo = $1 AND user_hi = $2`, [lo, hi])).rows[0]!.id);
        await c.query(`UPDATE conversation_participants SET hidden = false WHERE conversation_id = $1 AND user_id = $2`, [id, userId]);
      }
      // Remember the introduction on the conversation itself: retention removes old requests, the basis must not go with them.
      if (introducedAt && basis) await c.query(`UPDATE conversations SET introduced_at = $2::timestamptz, introduced_by = $3 WHERE id = $1 AND (introduced_at IS NULL OR introduced_at < $2::timestamptz)`, [id, iso(introducedAt), introducedBy]);
      const view = await this.views(c, userId, id);
      return ok({ conversation: view[0]!, created });
    });
  }

  private async views(c: PgQueryable, userId: string, only: string | null): Promise<ConversationView[]> {
    const { rows } = await c.query(`SELECT k.id, o.display_name, o.username, o.avatar_url, wcim_chat_basis(me.user_id, o.id) AS basis, i.display_name AS introducer, me.muted,
        (SELECT count(*)::int FROM messages x WHERE x.conversation_id = k.id AND x.sender_id <> me.user_id AND x.id > me.last_read_id) AS unread,
        l.body AS last_body, l.sender_id AS last_sender, l.created_at AS last_at,
        (SELECT count(*)::int FROM activity_proposals p WHERE p.conversation_id = k.id AND ((p.status = 'pending' AND p.expires_at > now()) OR (p.status = 'accepted' AND p.starts_at > now()))) AS plans
      FROM conversation_participants me
      JOIN conversations k ON k.id = me.conversation_id
      JOIN users o ON o.id = CASE WHEN k.user_lo = me.user_id THEN k.user_hi ELSE k.user_lo END
      LEFT JOIN users i ON i.id = k.introduced_by
      LEFT JOIN LATERAL (SELECT body, sender_id, created_at FROM messages x WHERE x.conversation_id = k.id AND x.id > me.cleared_before_id ORDER BY x.id DESC LIMIT 1) l ON true
      WHERE me.user_id = $1 AND ($2::uuid IS NULL AND NOT me.hidden OR k.id = $2::uuid)
      ORDER BY coalesce(k.last_message_at, k.created_at) DESC, k.id LIMIT 100`, [userId, only]);
    return rows.map((r) => {
      const basis = r.basis ? (asStr(r.basis) as Basis) : null;
      return {
        id: asStr(r.id),
        // A closed conversation shows the name it had and nothing more about the person.
        with: { displayName: asStr(r.display_name), username: basis ? optStr(r.username) : null, avatarUrl: basis ? optStr(r.avatar_url) : null },
        basis, canSend: basis !== null, introducedBy: optStr(r.introducer), unread: Number(r.unread), muted: r.muted === true,
        lastMessage: r.last_body === null || r.last_body === undefined ? null : { text: asStr(r.last_body).slice(0, 120), mine: asStr(r.last_sender) === userId, at: iso(r.last_at)! },
        openPlans: Number(r.plans),
      };
    });
  }

  async list(userId: string): Promise<Out<{ conversations: ConversationView[]; unread: number }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('chat.list', async () => {
      const conversations = await this.views(this.pool, userId, null);
      return ok({ conversations, unread: conversations.filter((x) => !x.muted).reduce((n, x) => n + x.unread, 0) });
    });
  }

  async thread(userId: string, conversationId: string, q: { before?: string; after?: string } = {}): Promise<Out<Thread>> {
    if (!validIds(userId, conversationId)) return fail('NOT_FOUND');
    return this.guard('chat.thread', async () => {
      const p = await this.pair(this.pool, userId, conversationId);
      if (!p) return fail('NOT_FOUND');
      const me = (await this.pool.query(`SELECT cleared_before_id::text AS cleared, last_read_id::text AS read FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2`, [p.id, userId])).rows[0]!;
      const cleared = asStr(me.cleared);
      const sql = `SELECT id::text AS id, sender_id, client_id, body, created_at FROM messages WHERE conversation_id = $1 AND id > $2::bigint`;
      const after = q.after !== undefined;
      const res = after
        ? await this.pool.query(`${sql} AND id > $3::bigint ORDER BY messages.id ASC LIMIT ${AFTER_PAGE + 1}`, [p.id, cleared, q.after])
        : await this.pool.query(`${sql} AND ($3::bigint IS NULL OR id < $3::bigint) ORDER BY messages.id DESC LIMIT ${PAGE + 1}`, [p.id, cleared, q.before ?? null]);
      const size = after ? AFTER_PAGE : PAGE, hasMore = res.rows.length > size;
      const rows = res.rows.slice(0, size);
      if (!after) rows.reverse();
      const conversation = (await this.views(this.pool, userId, p.id))[0]!;
      const proposals = await this.proposals(this.pool, userId, p.id, cleared, conversation.canSend);
      const starters = conversation.canSend && rows.length === 0 && !after && q.before === undefined ? await this.starters(userId, p, conversation) : [];
      return ok({
        conversation, proposals, starters, hasMore, readUpTo: asStr(me.read),
        messages: rows.map((r) => ({ id: asStr(r.id), mine: asStr(r.sender_id) === userId, body: asStr(r.body), at: iso(r.created_at)!, clientId: asStr(r.sender_id) === userId ? asStr(r.client_id) : null })),
      });
    });
  }

  /** First-message ideas from things both really share and the other person shows. Nothing shared = nothing suggested. Never sent for anyone. */
  private async starters(userId: string, p: Pair, v: ConversationView): Promise<Starter[]> {
    const out: string[] = [];
    const first = v.with.displayName.split(/\s+/)[0]!;
    try {
      const u = await this.pool.query(`SELECT i.name, o.current AS other_current, m.current AS my_current, o.programme
          FROM profile_universities m JOIN profile_universities o ON o.institution_id = m.institution_id AND o.user_id = $2 AND o.visible
          JOIN institutions i ON i.id = m.institution_id WHERE m.user_id = $1 AND m.visible ORDER BY o.current DESC, i.name LIMIT 1`, [userId, p.other]);
      const s = u.rows[0];
      if (s) out.push(`Hi ${first}, I see we both list ${asStr(s.name)}. ${s.other_current === true ? 'What are you studying at the moment?' : 'What did you study there?'}`);
      const k = await this.pool.query(`SELECT c.name FROM community_members m JOIN community_members o ON o.community_id = m.community_id AND o.user_id = $2 AND o.status = 'active' AND o.show_membership
          JOIN communities c ON c.id = m.community_id AND c.status = 'approved' WHERE m.user_id = $1 AND m.status = 'active' ORDER BY c.name LIMIT 1`, [userId, p.other]);
      if (k.rows[0]) out.push(`Hi ${first}, we’re both in ${asStr(k.rows[0].name)}. What brought you to it?`);
      if (v.basis === 'introduction' && v.introducedBy) out.push(`Hi ${first}, ${v.introducedBy} introduced us. What are you working on at the moment?`);
      else {
        const h = await this.pool.query(`SELECT headline FROM users WHERE id = $1`, [p.other]);
        const headline = optStr(h.rows[0]?.headline);
        if (headline) out.push(`Hi ${first}, your profile says “${headline}”. What are you working on currently?`);
      }
    } catch (e) { this.log.warn('chat.starters.skipped', { errName: (e as Error)?.name ?? 'Error' }); }
    return out.slice(0, 3).map((text) => ({ text }));
  }

  // ------------------------------------------------------------------ messages
  async send(userId: string, conversationId: string, clientId: string, body: string): Promise<Out<{ message: MessageView; duplicate: boolean }>> {
    if (!validIds(userId, conversationId, clientId)) return fail('NOT_FOUND');
    type R = { message: MessageView; duplicate: boolean };
    return this.tx<R>('chat.send', async (c) => {
      const p = await this.pair(c, userId, conversationId);
      if (!p) return fail('NOT_FOUND');
      await this.lockConversation(c, p);
      const view = (r: Row): MessageView => ({ id: asStr(r.id), mine: true, body: asStr(r.body), at: iso(r.created_at)!, clientId });
      // A retry of something already stored is answered with what was stored, whatever has happened since.
      const prev = await c.query(`SELECT id::text AS id, conversation_id, body, created_at FROM messages WHERE sender_id = $1 AND client_id = $2`, [userId, clientId]);
      if (prev.rows[0]) return prev.rows[0].conversation_id === p.id && prev.rows[0].body === body ? ok({ message: view(prev.rows[0]), duplicate: true }) : fail('IDEMPOTENCY_CONFLICT');
      if (!(await this.basis(c, userId, p.other))) return fail('NOT_ELIGIBLE');

      const s = (await c.query(`SELECT
          (SELECT count(*)::int FROM messages WHERE sender_id = $1 AND created_at > now() - interval '1 minute') AS minute,
          EXISTS (SELECT 1 FROM messages WHERE conversation_id = $2 AND sender_id = $1) AS i_wrote,
          EXISTS (SELECT 1 FROM messages WHERE conversation_id = $2 AND sender_id = $3) AS they_wrote,
          (SELECT count(*)::int FROM messages WHERE conversation_id = $2 AND sender_id = $1) AS mine,
          (SELECT count(DISTINCT conversation_id)::int FROM messages WHERE sender_id = $1 AND conversation_id <> $2 AND body = $4 AND length($4) > 20 AND created_at > now() - interval '1 hour') AS repeats`,
        [userId, p.id, p.other, body])).rows[0]!;
      if (Number(s.minute) >= this.lim.perMinute) { await this.abuse(c, userId, 'chat_rate_limited', p.id); return fail('RATE_LIMITED'); }
      if (s.they_wrote !== true && Number(s.mine) >= this.lim.beforeFirstReply) { await this.abuse(c, userId, 'chat_flood_refused', p.id); return fail('COOLDOWN'); }
      if (Number(s.repeats) >= this.lim.sameTextConversations) { await this.abuse(c, userId, 'chat_repeat_refused', p.id); return fail('COOLDOWN'); }

      const ins = await c.query(`INSERT INTO messages (conversation_id, sender_id, client_id, body) VALUES ($1,$2,$3,$4) RETURNING id::text AS id, body, created_at`, [p.id, userId, clientId, body]);
      const row = ins.rows[0]!;
      await c.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [p.id]);
      await c.query(`UPDATE conversation_participants SET hidden = false, last_read_id = CASE WHEN user_id = $2 THEN $3::bigint ELSE last_read_id END WHERE conversation_id = $1`, [p.id, userId, row.id]);
      if (s.i_wrote !== true) await metric(c, s.they_wrote === true ? 'conversation_reply_received' : 'first_message_sent');
      await this.tell(c, 'message_received', p);
      return ok({ message: view(row), duplicate: false });
    });
  }

  async read(userId: string, conversationId: string, upTo: string): Promise<Out<{ readUpTo: string }>> {
    if (!validIds(userId, conversationId)) return fail('NOT_FOUND');
    return this.tx<{ readUpTo: string }>('chat.read', async (c) => {
      const p = await this.pair(c, userId, conversationId);
      if (!p) return fail('NOT_FOUND');
      const r = await c.query(`UPDATE conversation_participants SET last_read_id = greatest(last_read_id, least($3::bigint, coalesce((SELECT max(id) FROM messages WHERE conversation_id = $1), 0)))
        WHERE conversation_id = $1 AND user_id = $2 RETURNING last_read_id::text AS v`, [p.id, userId, upTo]);
      await c.query(`UPDATE notification_outbox SET read_at = now() WHERE recipient_user_id = $1 AND read_at IS NULL AND event_type = ANY($2::text[]) AND payload->>'ref' = $3`, [userId, [...CHAT_EVENTS], p.id]);
      return ok({ readUpTo: asStr(r.rows[0]!.v) });
    });
  }

  async mute(userId: string, conversationId: string, muted: boolean): Promise<Out<{ muted: boolean }>> {
    if (!validIds(userId, conversationId)) return fail('NOT_FOUND');
    return this.guard('chat.mute', async () => {
      const r = await this.pool.query(`UPDATE conversation_participants SET muted = $3 WHERE conversation_id = $1 AND user_id = $2 RETURNING muted`, [conversationId, userId, muted]);
      return r.rows[0] ? ok({ muted }) : fail('NOT_FOUND');
    });
  }

  /** "Delete for me": hides everything so far from the caller only. The other person keeps their copy; reported messages keep their evidence copy. */
  async clear(userId: string, conversationId: string): Promise<Out<{ cleared: true }>> {
    if (!validIds(userId, conversationId)) return fail('NOT_FOUND');
    return this.tx<{ cleared: true }>('chat.clear', async (c) => {
      const p = await this.pair(c, userId, conversationId);
      if (!p) return fail('NOT_FOUND');
      await c.query(`SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE`, [p.id]);
      await c.query(`UPDATE conversation_participants SET hidden = true,
          cleared_before_id = coalesce((SELECT max(id) FROM messages WHERE conversation_id = $1), cleared_before_id),
          last_read_id = greatest(last_read_id, coalesce((SELECT max(id) FROM messages WHERE conversation_id = $1), 0))
        WHERE conversation_id = $1 AND user_id = $2`, [p.id, userId]);
      return ok({ cleared: true as const });
    });
  }

  // ------------------------------------------------------------------ activity proposals
  private async proposals(c: PgQueryable, userId: string, conversationId: string, cleared: string, canSend: boolean, only: string | null = null): Promise<ProposalView[]> {
    const { rows } = await c.query(`SELECT p.*, p.expires_at <= now() AS lapsed, p.starts_at <= now() AS started,
        (SELECT met FROM activity_confirmations x WHERE x.proposal_id = p.id AND x.user_id = $2) AS my_met,
        (SELECT count(*)::int FROM activity_confirmations x WHERE x.proposal_id = p.id AND x.met) AS met_count
      FROM activity_proposals p WHERE p.conversation_id = $1 AND ($4::uuid IS NULL OR p.id = $4::uuid)
        AND ($3::bigint = 0 OR (p.status = 'pending' AND p.expires_at > now()) OR (p.status = 'accepted' AND p.starts_at > now())
             OR p.created_at > coalesce((SELECT created_at FROM messages WHERE id = $3::bigint), '-infinity'))
      ORDER BY p.created_at DESC, p.id LIMIT 20`, [conversationId, userId, cleared, only]);
    return rows.reverse().map((r) => {
      const status = (r.status === 'pending' && r.lapsed === true ? 'expired' : asStr(r.status)) as ProposalView['status'];
      const waitingForMe = status === 'pending' && r.awaiting_id === userId;
      const can: ProposalView['can'] = [];
      if (waitingForMe) { if (canSend) can.push('accept', 'counter'); can.push('decline'); }
      if (status === 'pending' && !waitingForMe) can.push('cancel');
      if (status === 'accepted' && r.started !== true) can.push('cancel');
      const myMet = r.my_met === null || r.my_met === undefined ? null : r.my_met === true;
      if (status === 'accepted' && r.started === true && myMet === null) can.push('met');
      return {
        id: asStr(r.id), activity: asStr(r.activity), customLabel: optStr(r.custom_label), startsAt: iso(r.starts_at)!, timeZone: asStr(r.time_zone), venue: optStr(r.venue), note: optStr(r.note),
        status, revision: Number(r.revision), proposedByMe: r.proposer_id === userId, can, waitingForMe, met: { mine: myMet, both: Number(r.met_count) === 2 }, createdAt: iso(r.created_at)!,
      };
    });
  }
  private async oneProposal(c: PgQueryable, userId: string, p: Pair, id: string): Promise<ProposalView> {
    return (await this.proposals(c, userId, p.id, '0', (await this.basis(c, userId, p.other)) !== null, id))[0]!;
  }

  private timeOk(startsAt: string): boolean {
    const t = Date.parse(startsAt);
    return Number.isFinite(t) && t > Date.now() + MIN_AHEAD_MS && t < Date.now() + MAX_AHEAD_DAYS * 86_400_000;
  }

  async propose(userId: string, conversationId: string, input: ProposalInput): Promise<Out<{ proposal: ProposalView; duplicate: boolean }>> {
    if (!validIds(userId, conversationId, input.clientId)) return fail('NOT_FOUND');
    type R = { proposal: ProposalView; duplicate: boolean };
    return this.tx<R>('chat.propose', async (c) => {
      const p = await this.pair(c, userId, conversationId);
      if (!p) return fail('NOT_FOUND');
      await this.lockConversation(c, p);
      const prev = await c.query(`SELECT id, conversation_id, activity FROM activity_proposals WHERE proposer_id = $1 AND client_id = $2`, [userId, input.clientId]);
      if (prev.rows[0]) {
        if (prev.rows[0].conversation_id !== p.id || prev.rows[0].activity !== input.activity) return fail('IDEMPOTENCY_CONFLICT');
        return ok({ proposal: await this.oneProposal(c, userId, p, asStr(prev.rows[0].id)), duplicate: true });
      }
      if (!(await this.basis(c, userId, p.other))) return fail('NOT_ELIGIBLE');
      if (!this.timeOk(input.startsAt)) return fail('INVALID_INPUT');
      const n = (await c.query(`SELECT
          (SELECT count(*)::int FROM activity_proposals WHERE conversation_id = $1 AND status = 'pending' AND expires_at > now()) AS open,
          (SELECT count(*)::int FROM activity_proposals WHERE proposer_id = $2 AND created_at > now() - interval '1 day') AS today`, [p.id, userId])).rows[0]!;
      if (Number(n.open) >= this.lim.openProposals) return fail('QUOTA_EXCEEDED');
      if (Number(n.today) >= this.lim.proposalsPerDay) return fail('QUOTA_EXCEEDED');
      const ins = await c.query(`INSERT INTO activity_proposals (conversation_id, proposer_id, client_id, activity, custom_label, starts_at, time_zone, venue, note, awaiting_id, expires_at)
        VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10, LEAST($6::timestamptz, now() + make_interval(days => ${PENDING_DAYS}))) RETURNING id`,
        [p.id, userId, input.clientId, input.activity, input.customLabel ?? null, input.startsAt, input.timeZone, input.venue ?? null, input.note ?? null, p.other]);
      await c.query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [p.id]);
      await c.query(`UPDATE conversation_participants SET hidden = false WHERE conversation_id = $1`, [p.id]);
      await metric(c, 'activity_proposed');
      await this.tell(c, 'activity_proposed', p);
      return ok({ proposal: await this.oneProposal(c, userId, p, asStr(ins.rows[0]!.id)), duplicate: false });
    });
  }

  /**
   * The only way a proposal changes. State machine:
   *   pending  -(awaiting person: accept)->  accepted
   *   pending  -(awaiting person: decline)-> declined
   *   pending  -(awaiting person: counter)-> pending, revision+1, the other person now awaited
   *   pending  -(person who made the current offer: cancel)-> cancelled
   *   accepted -(either, before it starts: cancel)-> cancelled
   *   pending  -(time passes)-> expired
   * `revision` names the offer being answered, so nobody accepts a time they have not seen.
   */
  async respond(userId: string, proposalId: string, a: ProposalAnswer): Promise<Out<{ proposal: ProposalView }>> {
    if (!validIds(userId, proposalId)) return fail('NOT_FOUND');
    return this.tx<{ proposal: ProposalView }>('chat.respond', async (c) => {
      const found = await c.query(`SELECT p.conversation_id FROM activity_proposals p JOIN conversations k ON k.id = p.conversation_id WHERE p.id = $1 AND $2::uuid IN (k.user_lo, k.user_hi)`, [proposalId, userId]);
      if (!found.rows[0]) return fail('NOT_FOUND');
      const p = (await this.pair(c, userId, asStr(found.rows[0].conversation_id)))!;
      await this.lockConversation(c, p);
      const x = (await c.query(`SELECT status, revision, awaiting_id, decided_by, expires_at <= now() AS lapsed, starts_at <= now() AS started FROM activity_proposals WHERE id = $1 FOR UPDATE`, [proposalId])).rows[0]!;
      const done = async () => ok({ proposal: await this.oneProposal(c, userId, p, proposalId) });
      // The same answer arriving twice (a retry after a lost reply) is not an error.
      const wanted = a.action === 'accept' ? 'accepted' : a.action === 'decline' ? 'declined' : a.action === 'cancel' ? 'cancelled' : null;
      if (wanted && x.status === wanted && x.decided_by === userId && Number(x.revision) === a.revision) return done();
      if (Number(x.revision) !== a.revision) return fail('INVALID_STATE');
      if (x.status === 'pending' && x.lapsed === true) return fail('EXPIRED');
      const mine = x.status === 'pending' && x.awaiting_id === userId;

      if (a.action === 'cancel') {
        if (!((x.status === 'pending' && !mine) || (x.status === 'accepted' && x.started !== true))) return fail('INVALID_STATE');
      } else if (!mine) return fail('INVALID_STATE');
      if ((a.action === 'accept' || a.action === 'counter') && !(await this.basis(c, userId, p.other))) return fail('NOT_ELIGIBLE');

      if (a.action === 'counter') {
        if (!this.timeOk(a.startsAt!)) return fail('INVALID_INPUT');
        if (a.revision >= 20) return fail('QUOTA_EXCEEDED');
        await c.query(`UPDATE activity_proposals SET starts_at = $2::timestamptz, time_zone = $3, venue = coalesce($4, venue), revision = revision + 1, awaiting_id = $5,
          expires_at = LEAST($2::timestamptz, now() + make_interval(days => ${PENDING_DAYS})), updated_at = now() WHERE id = $1`, [proposalId, a.startsAt, a.timeZone, a.venue ?? null, p.other]);
        await metric(c, 'activity_rescheduled');
        await this.tell(c, 'activity_rescheduled', p);
        return done();
      }
      await c.query(`UPDATE activity_proposals SET status = $2, awaiting_id = NULL, decided_by = $3, updated_at = now() WHERE id = $1`, [proposalId, wanted, userId]);
      if (a.action === 'accept') {
        await metric(c, 'activity_accepted');
        const again = await c.query(`SELECT 1 FROM activity_proposals WHERE conversation_id = $1 AND status = 'accepted' AND id <> $2 LIMIT 1`, [p.id, proposalId]);
        if (again.rows[0]) await metric(c, 'activity_repeat');
        await this.tell(c, 'activity_accepted', p);
      } else if (a.action === 'decline') { await metric(c, 'activity_declined'); await this.tell(c, 'activity_declined', p); }
      else {
        await metric(c, 'activity_cancelled');
        if (await this.basis(c, userId, p.other)) await this.tell(c, 'activity_cancelled', p);
      }
      return done();
    });
  }

  /** "Did you meet?" One answer each, after the planned time. Counted only when both say yes. */
  async met(userId: string, proposalId: string, met: boolean): Promise<Out<{ proposal: ProposalView }>> {
    if (!validIds(userId, proposalId)) return fail('NOT_FOUND');
    return this.tx<{ proposal: ProposalView }>('chat.met', async (c) => {
      const found = await c.query(`SELECT p.conversation_id, p.status, p.starts_at <= now() AS started FROM activity_proposals p JOIN conversations k ON k.id = p.conversation_id
        WHERE p.id = $1 AND $2::uuid IN (k.user_lo, k.user_hi) FOR UPDATE OF p`, [proposalId, userId]);
      const x = found.rows[0];
      if (!x) return fail('NOT_FOUND');
      if (x.status !== 'accepted' || x.started !== true) return fail('INVALID_STATE');
      const p = (await this.pair(c, userId, asStr(x.conversation_id)))!;
      const ins = await c.query(`INSERT INTO activity_confirmations (proposal_id, user_id, met) VALUES ($1,$2,$3) ON CONFLICT (proposal_id, user_id) DO NOTHING RETURNING met`, [proposalId, userId, met]);
      if (ins.rows[0] && met) {
        const n = await c.query(`SELECT count(*)::int AS n FROM activity_confirmations WHERE proposal_id = $1 AND met`, [proposalId]);
        if (Number(n.rows[0]!.n) === 2) await metric(c, 'meeting_confirmed_by_participants');
      }
      return ok({ proposal: await this.oneProposal(c, userId, p, proposalId) });
    });
  }
}
