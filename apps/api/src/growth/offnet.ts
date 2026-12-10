// Introductions to someone who is NOT on Olora.
//   requester asks one of their own connections -> that connector accepts, declines or ignores -> the connector privately sends a single-use link
//   -> the invited person decides whether to join and accept -> only then, and only over a normal confirmed path, can a normal introduction start.
// Olora cannot know who knows a non-member, and never claims to. No profile, account or contact record is ever created for the non-member:
// only the name and short context the requester typed, visible to the requester and the chosen connector, and erased on refusal or after retention.
import { createHash } from 'node:crypto';
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import type { IntroService } from '../server/app.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, containsContactDetails, iso, isContactVerified, metric, optStr, sha256, trustAudit, validIds } from '../trust/common.ts';
import { closeByTarget, insertLink, type CreatedLink } from './invites.ts';

export const OFFNET_DAYS = 30, MAX_OPEN_OFFNET = 5, MAX_OFFNET_PER_DAY = 10, MAX_CONNECTOR_PENDING = 10, MAX_LINKS_PER_REQUEST = 3, OFFNET_LINK_DAYS = 7, DECLINE_COOLDOWN_DAYS = 30;
const normName = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
/** Remembers "this connector said no about this name" without keeping the name: only a hash, in the shared limiter table. */
const cooldownKey = (requesterId: string, connectorId: string, name: string) => sha256(`offcool:${requesterId}:${connectorId}:${normName(name)}`);

export interface ConnectorOption { connectionId: string; displayName: string; username: string | null }
export type OffnetStatus = 'pending_connector' | 'connector_accepted' | 'target_joined' | 'introduced' | 'connector_declined' | 'target_declined' | 'cancelled' | 'expired';
export interface OffnetView {
  id: string; role: 'requester' | 'connector'; status: OffnetStatus; otherName: string; targetName: string | null; targetContext: string | null; message: string | null;
  createdAt: string; expiresAt: string; linksIssued: number; linkActive: boolean; introductionId: string | null;
}

export async function expireOffnet(c: PgQueryable): Promise<number> {
  const r = await c.query(`UPDATE offnet_requests SET status = 'expired', closed_at = now() WHERE closed_at IS NULL AND expires_at <= now() RETURNING id`);
  if (r.rows.length) await c.query(`UPDATE invite_links SET revoked_at = coalesce(revoked_at, now()) WHERE offnet_id = ANY($1::uuid[])`, [r.rows.map((x) => x.id)]);
  return r.rows.length;
}

const CONNECTOR_SQL = `
  SELECT t.id AS connection_id, u.id AS user_id, u.display_name, u.username
    FROM wcim_trusted_relationships t
    JOIN users u ON u.id = CASE WHEN t.source_user_id = $1 THEN t.target_user_id ELSE t.source_user_id END
   WHERE (t.source_user_id = $1 OR t.target_user_id = $1) AND u.account_status = 'active' AND u.accepts_introductions AND u.allow_offnet_requests
     AND NOT wcim_has_restriction(u.id, ARRAY['suspend_temporary','suspend_permanent','suspend_introductions'])`;

export class OffnetService extends BaseService {
  private readonly intro: IntroService;
  private readonly requireContact: boolean;
  constructor(pool: SocialPool, intro: IntroService, o: { logger?: Logger; requireVerifiedContact?: boolean } = {}) {
    super(pool, o.logger); this.intro = intro; this.requireContact = o.requireVerifiedContact ?? false;
  }

  /** The caller's OWN confirmed connections who are open to such requests. Nobody's connections but the caller's are consulted. */
  async connectors(userId: string): Promise<Out<ConnectorOption[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('offnet.connectors', async () => {
      const { rows } = await this.pool.query(`${CONNECTOR_SQL} ORDER BY lower(u.display_name), t.id LIMIT 200`, [userId]);
      return ok(rows.map((r) => ({ connectionId: asStr(r.connection_id), displayName: asStr(r.display_name), username: optStr(r.username) })));
    });
  }

  async create(userId: string, input: { connectionId: string; targetName: string; targetContext?: string; message: string }, idempotencyKey: string): Promise<Out<{ id: string }>> {
    if (!validIds(userId, input.connectionId)) return fail('NOT_FOUND');
    if (containsContactDetails(input.targetName) || containsContactDetails(input.targetContext ?? '')) return fail('INVALID_INPUT');
    const hash = createHash('sha256').update(JSON.stringify([input.connectionId, input.targetName, input.targetContext ?? null, input.message])).digest('hex');
    return this.tx<{ id: string }>('offnet.create', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`offnet:${userId}`]);
      const prev = await c.query(`SELECT request_hash, response FROM mutation_idempotency WHERE user_id = $1 AND scope = 'offnet.create' AND idempotency_key = $2`, [userId, idempotencyKey]);
      if (prev.rows[0]) return asStr(prev.rows[0].request_hash) === hash ? ok(prev.rows[0].response as { id: string }) : fail('IDEMPOTENCY_CONFLICT');
      if (this.requireContact && !(await isContactVerified(c, userId))) return fail('CONTACT_NOT_VERIFIED');
      const k = await c.query(`${CONNECTOR_SQL} AND t.id = $2`, [userId, input.connectionId]);
      if (!k.rows[0]) return fail('NOT_ELIGIBLE');
      const connectorId = asStr(k.rows[0].user_id);
      await expireOffnet(c);
      const cool = await c.query(`SELECT 1 FROM rate_limit_buckets WHERE key = $1 AND reset_at > now()`, [cooldownKey(userId, connectorId, input.targetName)]);
      if (cool.rows[0]) return fail('COOLDOWN');
      const q = await c.query(
        `SELECT count(*) FILTER (WHERE closed_at IS NULL)::int AS open, count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS day,
                count(*) FILTER (WHERE closed_at IS NULL AND connector_id = $2 AND lower(target_name) = lower($3))::int AS dup
           FROM offnet_requests WHERE requester_id = $1`, [userId, connectorId, input.targetName]);
      if (Number(q.rows[0]!.dup) > 0) return fail('DUPLICATE_OPEN');
      if (Number(q.rows[0]!.open) >= MAX_OPEN_OFFNET || Number(q.rows[0]!.day) >= MAX_OFFNET_PER_DAY) return fail('QUOTA_EXCEEDED');
      // A connector cannot be buried: their unanswered queue is capped across all requesters.
      const busy = await c.query(`SELECT count(*)::int AS n FROM offnet_requests WHERE connector_id = $1 AND status = 'pending_connector' AND closed_at IS NULL`, [connectorId]);
      if (Number(busy.rows[0]!.n) >= MAX_CONNECTOR_PENDING) return fail('NOT_ELIGIBLE');
      const r = await c.query(`INSERT INTO offnet_requests (requester_id, connector_id, target_name, target_context, message, expires_at)
        VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6::int)) RETURNING id`, [userId, connectorId, input.targetName, input.targetContext ?? null, input.message, OFFNET_DAYS]);
      const out = { id: asStr(r.rows[0]!.id) };
      await c.query(`INSERT INTO mutation_idempotency (user_id, scope, idempotency_key, request_hash, response) VALUES ($1,'offnet.create',$2,$3,$4::jsonb)`, [userId, idempotencyKey, hash, JSON.stringify(out)]);
      await metric(c, 'offnet_requested');
      await trustAudit(c, 'offnet_requested', userId, 'offnet', out.id);
      return ok(out);
    });
  }

  async list(userId: string): Promise<Out<OffnetView[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<OffnetView[]>('offnet.list', async (c) => {
      await expireOffnet(c);
      const { rows } = await c.query(
        `SELECT q.*, a.display_name AS requester_name, b.display_name AS connector_name,
                EXISTS (SELECT 1 FROM invite_links l WHERE l.offnet_id = q.id AND l.revoked_at IS NULL AND l.use_count = 0 AND l.expires_at > now()) AS link_active
           FROM offnet_requests q JOIN users a ON a.id = q.requester_id JOIN users b ON b.id = q.connector_id
          WHERE (q.requester_id = $1 OR q.connector_id = $1) AND NOT wcim_users_blocked(q.requester_id, q.connector_id)
          ORDER BY (q.closed_at IS NOT NULL), q.created_at DESC LIMIT 100`, [userId]);
      return ok(rows.map((r) => {
        const requester = r.requester_id === userId;
        return { id: asStr(r.id), role: requester ? 'requester' as const : 'connector' as const, status: asStr(r.status) as OffnetStatus,
          otherName: asStr(requester ? r.connector_name : r.requester_name), targetName: optStr(r.target_name), targetContext: optStr(r.target_context), message: optStr(r.message),
          createdAt: iso(r.created_at)!, expiresAt: iso(r.expires_at)!, linksIssued: Number(r.invites_issued), linkActive: !requester && r.link_active === true,
          introductionId: requester && r.introduction_id !== null ? asStr(r.introduction_id) : null };
      }));
    });
  }

  private async lock(c: PgQueryable, id: string, userId: string): Promise<Record<string, unknown> | null> {
    await expireOffnet(c);
    const { rows } = await c.query(`SELECT * FROM offnet_requests WHERE id = $1 AND (requester_id = $2 OR connector_id = $2) AND NOT wcim_users_blocked(requester_id, connector_id) FOR UPDATE`, [id, userId]);
    return rows[0] ?? null;
  }
  private async close(c: PgQueryable, r: Record<string, unknown>, status: 'cancelled' | 'connector_declined'): Promise<void> {
    await c.query(`UPDATE offnet_requests SET status = $2, closed_at = now() WHERE id = $1`, [r.id, status]);
    await c.query(`UPDATE invite_links SET revoked_at = coalesce(revoked_at, now()) WHERE offnet_id = $1`, [r.id]);
    if (status === 'connector_declined' && r.target_name !== null) {
      await c.query(`INSERT INTO rate_limit_buckets (key, n, reset_at) VALUES ($1, 1, now() + make_interval(days => $2::int)) ON CONFLICT (key) DO UPDATE SET reset_at = EXCLUDED.reset_at`,
        [cooldownKey(asStr(r.requester_id), asStr(r.connector_id), asStr(r.target_name)), DECLINE_COOLDOWN_DAYS]);
    }
  }

  /** The connector's answer. "Ignore" needs no call: the request simply expires. A connector may also withdraw after accepting. */
  async respond(userId: string, id: string, decision: 'accept' | 'decline'): Promise<Out<{ status: OffnetStatus }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: OffnetStatus }>('offnet.respond', async (c) => {
      const r = await this.lock(c, id, userId);
      if (!r || r.connector_id !== userId) return fail('NOT_FOUND');
      const status = asStr(r.status) as OffnetStatus;
      if (decision === 'accept') {
        if (status === 'connector_accepted') return ok({ status });
        if (status !== 'pending_connector') return fail('INVALID_STATE');
        const still = await c.query(`${CONNECTOR_SQL} AND u.id = $2`, [r.requester_id, userId]);
        if (!still.rows[0]) return fail('NOT_ELIGIBLE'); // the connection or the connector's consent ended meanwhile
        await c.query(`UPDATE offnet_requests SET status = 'connector_accepted' WHERE id = $1`, [id]);
        await metric(c, 'offnet_connector_accepted');
        await trustAudit(c, 'offnet_connector_accepted', userId, 'offnet', id);
        return ok({ status: 'connector_accepted' });
      }
      if (status === 'connector_declined') return ok({ status });
      if (r.closed_at !== null) return fail('INVALID_STATE');
      await this.close(c, r, 'connector_declined');
      await trustAudit(c, 'offnet_connector_declined', userId, 'offnet', id);
      return ok({ status: 'connector_declined' });
    });
  }

  /** Connector only. Replaces any earlier unused link; at most three per request. The requester never sees the token. */
  async issueLink(userId: string, id: string): Promise<Out<CreatedLink>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<CreatedLink>('offnet.link', async (c) => {
      const r = await this.lock(c, id, userId);
      if (!r || r.connector_id !== userId) return fail('NOT_FOUND');
      if (r.status !== 'connector_accepted') return fail('INVALID_STATE');
      if (this.requireContact && !(await isContactVerified(c, userId))) return fail('CONTACT_NOT_VERIFIED');
      if (Number(r.invites_issued) >= MAX_LINKS_PER_REQUEST) return fail('QUOTA_EXCEEDED');
      await c.query(`UPDATE invite_links SET revoked_at = now() WHERE offnet_id = $1 AND revoked_at IS NULL`, [id]);
      await c.query(`UPDATE offnet_requests SET invites_issued = invites_issued + 1 WHERE id = $1`, [id]);
      const days = Math.max(1, Math.min(OFFNET_LINK_DAYS, Math.ceil((new Date(iso(r.expires_at)!).getTime() - Date.now()) / 86_400_000)));
      return ok(await insertLink(c, userId, 'offnet', id, 1, days));
    });
  }

  async revokeLink(userId: string, id: string): Promise<Out<{ revoked: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ revoked: true }>('offnet.link.revoke', async (c) => {
      const r = await this.lock(c, id, userId);
      if (!r || r.connector_id !== userId) return fail('NOT_FOUND');
      await c.query(`UPDATE invite_links SET revoked_at = now() WHERE offnet_id = $1 AND revoked_at IS NULL`, [id]);
      return ok({ revoked: true as const });
    });
  }

  async cancel(userId: string, id: string): Promise<Out<{ status: OffnetStatus }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: OffnetStatus }>('offnet.cancel', async (c) => {
      const r = await this.lock(c, id, userId);
      if (!r || r.requester_id !== userId) return fail('NOT_FOUND');
      if (r.status === 'cancelled') return ok({ status: 'cancelled' });
      if (r.closed_at !== null) return fail('INVALID_STATE');
      await this.close(c, r, 'cancelled');
      await trustAudit(c, 'offnet_cancelled', userId, 'offnet', id);
      return ok({ status: 'cancelled' });
    });
  }

  /** The invited person, now a member, changes their mind before the introduction starts. */
  async targetWithdraw(userId: string, id: string): Promise<Out<{ status: OffnetStatus }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: OffnetStatus }>('offnet.withdraw', async (c) => {
      const { rows } = await c.query(`SELECT id, closed_at, status FROM offnet_requests WHERE id = $1 AND target_user_id = $2 FOR UPDATE`, [id, userId]);
      if (!rows[0]) return fail('NOT_FOUND');
      if (rows[0].closed_at !== null) return rows[0].status === 'target_declined' ? ok({ status: 'target_declined' }) : fail('INVALID_STATE');
      await closeByTarget(c, id);
      return ok({ status: 'target_declined' });
    });
  }

  /** Requests where the caller is the invited person and has accepted. Names the two members involved; nothing else. */
  async invitedMe(userId: string): Promise<Out<Array<{ id: string; requesterName: string; connectorName: string; status: OffnetStatus }>>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('offnet.invitedMe', async () => {
      const { rows } = await this.pool.query(`SELECT q.id, q.status, a.display_name AS r, b.display_name AS k FROM offnet_requests q JOIN users a ON a.id = q.requester_id JOIN users b ON b.id = q.connector_id
        WHERE q.target_user_id = $1 AND NOT wcim_users_blocked(q.requester_id, $1) ORDER BY q.created_at DESC LIMIT 50`, [userId]);
      return ok(rows.map((x) => ({ id: asStr(x.id), requesterName: asStr(x.r), connectorName: asStr(x.k), status: asStr(x.status) as OffnetStatus })));
    });
  }

  /**
   * Once the invited person has joined and both connections are confirmed, start a NORMAL introduction: same eligibility check, same locks,
   * same state machine, connector and target each decide again. The requester never handles the target's id.
   */
  async introduce(userId: string, id: string): Promise<Out<{ introductionId: string }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.guard('offnet.introduce', async () => {
      const { rows } = await this.pool.query(`SELECT status, connector_id, target_user_id, message, introduction_id FROM offnet_requests WHERE id = $1 AND requester_id = $2 AND (closed_at IS NOT NULL OR expires_at > now())`, [id, userId]);
      const r = rows[0];
      if (!r) return fail('NOT_FOUND');
      if (r.status === 'introduced' && r.introduction_id !== null) return ok({ introductionId: asStr(r.introduction_id) });
      if (r.status !== 'target_joined' || r.target_user_id === null || r.message === null) return fail('INVALID_STATE');
      // The key is derived from the request id, so retries and double clicks create one introduction.
      const made = await this.intro.create(userId, { connectorId: asStr(r.connector_id), targetId: asStr(r.target_user_id), message: asStr(r.message) }, `offnet.${id}`);
      if (!made.ok) return fail(made.code === 'FORBIDDEN' || made.code === 'EXPIRED' ? 'INVALID_STATE' : made.code === 'TOO_MANY_OPEN' ? 'QUOTA_EXCEEDED' : made.code);
      await this.pool.query(`UPDATE offnet_requests SET status = 'introduced', introduction_id = $2, closed_at = now() WHERE id = $1 AND status = 'target_joined'`, [id, made.value.id]);
      await metric(this.pool, 'offnet_introduced');
      return ok({ introductionId: made.value.id });
    });
  }
}
