// Usernames: one unique lowercase handle per account, and the single "who may find whom" rule used by every username lookup.
// Findable = the target has a username, is active, turned ON "Let people find me", is not you and has no block with you in either direction.
// Every other case (unknown, hidden, blocked, yourself) is the SAME answer, so a lookup cannot be used to probe accounts.
import type { PgQueryable } from '../graph/pgStore.ts';
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { normalizeUsername, usernameProblem, type PersonView, type UserLookup } from '../contracts/index.ts';
import { communitySignalSql } from '../trust/overview.ts';
import { audit, asDate, asStr, fail, isUuid, ok, sqlState, TRUSTED_TYPES, withTx, type Out, type SocialPool } from './db.ts';

export interface Findable { targetId: string; person: PersonView }

export async function findByUsername(c: PgQueryable, viewerId: string, username: string): Promise<Findable | null> {
  const { rows } = await c.query(
    `SELECT u.id, u.display_name, u.avatar_url, u.username,
            CASE WHEN u.show_trust_count THEN ${communitySignalSql('u.id')} ELSE NULL END AS community_confirmed
       FROM users u
      WHERE u.username = $1 AND u.account_status = 'active' AND u.discoverable = true AND u.id <> $2::uuid AND NOT wcim_users_blocked(u.id, $2::uuid)\n        AND NOT wcim_has_restriction(u.id, ARRAY['suspend_temporary','suspend_permanent','restrict_profile'])`, [username, viewerId]);
  const r = rows[0];
  if (!r) return null;
  return { targetId: asStr(r.id), person: { displayName: asStr(r.display_name), avatarUrl: r.avatar_url === null ? null : asStr(r.avatar_url), username: asStr(r.username), communityConfirmed: r.community_confirmed === null || r.community_confirmed === undefined ? null : r.community_confirmed === true } };
}

export class UsernameService {
  private readonly pool: SocialPool;
  private readonly log: Logger;
  private readonly cooldownDays: number;
  constructor(pool: SocialPool, opts: { logger?: Logger; cooldownDays?: number } = {}) { this.pool = pool; this.log = opts.logger ?? noopLogger; this.cooldownDays = opts.cooldownDays ?? 7; }

  /** Is `raw` usable by `userId` right now? (own current username counts as available) */
  async check(userId: string, raw: string): Promise<Out<{ available: boolean; reason: string | null }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    const problem = usernameProblem(raw);
    const u = normalizeUsername(raw);
    if (problem || u === null) return ok({ available: false, reason: problem ?? 'characters' });
    try {
      const { rows } = await this.pool.query(`SELECT id FROM users WHERE username = $1`, [u]);
      return rows[0] && asStr(rows[0].id) !== userId ? ok({ available: false, reason: 'taken' }) : ok({ available: true, reason: null });
    } catch (e) { this.log.error('username.check.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** Set or change the caller's username. Idempotent for the same value. The unique index is the authority on "taken" (race-safe). */
  async set(userId: string, raw: string): Promise<Out<{ username: string }>> {
    const u = normalizeUsername(raw);
    if (!isUuid(userId) || u === null) return fail('INVALID_INPUT');
    try {
      return await withTx<Out<{ username: string }>>(this.pool, async (c) => {
        const cur = await c.query(
          `SELECT username, (username_changed_at IS NOT NULL AND username_changed_at > now() - make_interval(days => $2::int)) AS cooling
             FROM users WHERE id = $1 AND account_status = 'active' FOR UPDATE`, [userId, this.cooldownDays]);
        const row = cur.rows[0];
        if (!row) return fail('NOT_FOUND');
        const had = row.username === null ? null : asStr(row.username);
        if (had === u) return ok({ username: u });
        if (had !== null && row.cooling === true) return fail('USERNAME_COOLDOWN');
        await c.query(`UPDATE users SET username = $2, username_changed_at = CASE WHEN $3::boolean THEN now() ELSE username_changed_at END WHERE id = $1`, [userId, u, had !== null]);
        await audit(c, { type: had === null ? 'username_set' : 'username_changed', actorId: userId });
        return ok({ username: u });
      });
    } catch (e) {
      if (sqlState(e) === '23505') return fail('USERNAME_TAKEN');
      this.log.error('username.set.error', errFields(e)); return fail('INTERNAL');
    }
  }

  /** Lookup for the UI: what the viewer may see + the viewer's own relationship state with that person. */
  async lookup(viewerId: string, username: string): Promise<Out<UserLookup>> {
    if (!isUuid(viewerId)) return fail('INVALID_INPUT');
    try {
      const f = await findByUsername(this.pool, viewerId, username);
      if (!f) return fail('NOT_FOUND');
      const rel = await this.pool.query(
        `SELECT verification_status FROM relationships
          WHERE revoked_at IS NULL AND direction = 'mutual' AND relationship_type = ANY($3::text[])
            AND ((source_user_id = $1::uuid AND target_user_id = $2::uuid) OR (source_user_id = $2::uuid AND target_user_id = $1::uuid))
            AND NOT (verification_status <> 'confirmed' AND confirm_by IS NOT NULL AND confirm_by <= now()) LIMIT 1`, [viewerId, f.targetId, [...TRUSTED_TYPES]]);
      const existing = !rel.rows[0] ? 'none' : asStr(rel.rows[0].verification_status) === 'confirmed' ? 'confirmed' : 'pending';
      return ok({ user: f.person, existing });
    } catch (e) { this.log.error('username.lookup.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** Internal: username -> user id for search / introductions. Never returned to a client. */
  async resolve(viewerId: string, username: string): Promise<Out<Findable>> {
    if (!isUuid(viewerId)) return fail('INVALID_INPUT');
    try { const f = await findByUsername(this.pool, viewerId, username); return f ? ok(f) : fail('NOT_FOUND'); }
    catch (e) { this.log.error('username.resolve.error', errFields(e)); return fail('INTERNAL'); }
  }
}
export { asDate };
