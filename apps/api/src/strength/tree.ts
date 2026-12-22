// The introduction tree: the person is the root, the people they already know who can carry an introduction are the primary branches, the people each of them knows are the
// secondary branches (each person you could meet appears ONCE, under the introducer who looks best), and a few longer paths continue as private branches.
// Everything comes from stored relationships and goes through the same eligibility rules as search and discovery. Ranking is the existing chance estimate (strength/model.ts).
// PRIVACY: introducers are the viewer's own confirmed connections. A destination is shown only if the discovery rules already show them to this viewer. A private branch names
// nobody between the introducer and the destination: it carries no id, name, username or photo for that middle person.
import { BaseService, optStr, validIds } from '../trust/common.ts';
import { canConnectThrough, eligibleTarget, INTRO_BARRING_RESTRICTIONS } from '../discovery/eligibility.ts';
import { asStr, fail, ok, type Out } from '../social/db.ts';
import type { StrengthService } from './service.ts';
import type { ChanceBand, StrengthBand } from './model.ts';

export interface TreePerson { displayName: string; avatarUrl: string | null }
export interface TreeIntroducer extends TreePerson { id: string; tie: { band: StrengthBand; reasons: string[] }; reachable: number; shown: number }
export interface TreeDestination extends TreePerson { username: string; headline: string | null; introducerId: string; alsoVia: string[]; chance: { band: ChanceBand } | null; request: { state: 'pending_connector' | 'pending_target' } | null;
  /** Every way to this person through someone shown here, best chance first, each with its own estimate. */ routes: TreeRoute[];
  /** The viewer's OWN newest request to this person: open, or closed within the last 30 days (a cancelled one counts as none). */ latest: TreeLatest | null }
export interface TreeRoute { introducerId: string; chance: { band: ChanceBand } }
export interface TreeLatest { id: string; state: 'pending_connector' | 'pending_target' | 'accepted' | 'declined' | 'expired'; introducerId: string }
/** A longer path: it names nobody, not even the person at the end. Only which introducer it continues from. */
export interface TreePrivate { introducerId: string }
export interface IntroTree { me: TreePerson; introducers: TreeIntroducer[]; destinations: TreeDestination[]; privatePaths: TreePrivate[]; more: boolean }

const OTHER = (t: string, a: string) => `CASE WHEN ${t}.source_user_id = ${a} THEN ${t}.target_user_id ELSE ${t}.source_user_id END`;
/** Not someone you are already connected to, whether or not that connection carries introductions; and not someone barred from introductions, whom every request would be refused for. */
const NOT_MINE = `NOT EXISTS (SELECT 1 FROM relationships d WHERE d.direction = 'mutual' AND d.verification_status = 'confirmed' AND d.revoked_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now()) AND ((d.source_user_id = $1 AND d.target_user_id = u.id) OR (d.target_user_id = $1 AND d.source_user_id = u.id)))
  AND NOT wcim_has_restriction(u.id, ${INTRO_BARRING_RESTRICTIONS})`;

export class TreeService extends BaseService {
  private readonly strength: StrengthService;
  constructor(pool: ConstructorParameters<typeof BaseService>[0], strength: StrengthService, logger?: ConstructorParameters<typeof BaseService>[1]) { super(pool, logger); this.strength = strength; }

  /** @param o.introducers how many primary branches (default 8, max 14); o.perIntroducer destinations kept per branch (default 4, max 12); o.focus: only this introducer, with more of its destinations. */
  async tree(userId: string, o: { introducers?: number; perIntroducer?: number; focus?: string } = {}): Promise<Out<IntroTree>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const nI = Math.min(Math.max(Math.trunc(o.introducers ?? 8), 1), 14), per = Math.min(Math.max(Math.trunc(o.perIntroducer ?? 4), 1), 12);
    if (o.focus !== undefined && !validIds(o.focus)) return fail('INVALID_INPUT');
    return this.guard('tree', async () => {
      const me = await this.pool.query(`SELECT display_name, avatar_url FROM users WHERE id = $1`, [userId]);
      // primary branches: my confirmed connections who may carry introductions (same rule as routes), best first
      const mids = (await this.pool.query(`SELECT m.id, m.display_name, m.avatar_url, (SELECT count(*) FROM wcim_trusted_relationships b JOIN users u ON u.id = ${OTHER('b', 'm.id')}
              WHERE (b.source_user_id = m.id OR b.target_user_id = m.id) AND ${eligibleTarget('u', '$1')} AND ${NOT_MINE} AND NOT wcim_users_blocked(m.id, u.id))::int AS reach
          FROM wcim_trusted_relationships a JOIN users m ON m.id = ${OTHER('a', '$1')}
         WHERE (a.source_user_id = $1 OR a.target_user_id = $1) AND ${canConnectThrough('m')} AND NOT wcim_users_blocked(m.id, $1) AND ($2::uuid IS NULL OR m.id = $2::uuid)`, [userId, o.focus ?? null])).rows;
      if (mids.length === 0) return ok({ me: { displayName: asStr(me.rows[0]?.display_name ?? ''), avatarUrl: optStr(me.rows[0]?.avatar_url) ?? null }, introducers: [], destinations: [], privatePaths: [], more: false });
      const ties = await this.strength.ties(userId, mids.map((m) => asStr(m.id)));
      const ranked = mids.slice().sort((a, b) => (ties.get(asStr(b.id))!.score - ties.get(asStr(a.id))!.score) || (Number(b.reach) - Number(a.reach)) || asStr(a.display_name).localeCompare(asStr(b.display_name))).slice(0, nI);
      const ids = ranked.map((m) => asStr(m.id));
      // secondary branches: everyone those introducers know that I may see and do not already know
      const dest = ids.length === 0 ? [] : (await this.pool.query(`SELECT m.id AS mid, u.id, u.username, u.display_name, u.avatar_url, u.headline
          FROM unnest($2::uuid[]) AS m(id) JOIN wcim_trusted_relationships b ON b.source_user_id = m.id OR b.target_user_id = m.id
          JOIN users u ON u.id = ${OTHER('b', 'm.id')} WHERE ${eligibleTarget('u', '$1')} AND ${NOT_MINE} AND NOT wcim_users_blocked(m.id, u.id)
          ORDER BY u.display_name, u.username LIMIT 600`, [userId, ids])).rows;
      const by = new Map<string, { row: Record<string, unknown>; via: string[] }>();
      for (const r of dest) { const k = asStr(r.id); const e = by.get(k); if (e) e.via.push(asStr(r.mid)); else by.set(k, { row: r, via: [asStr(r.mid)] }); }
      // each destination once, under the introducer I am closest to
      const rankOf = new Map(ids.map((id, i) => [id, i])); const items: Array<{ connectorId: string; targetId: string; uid: string }> = [];
      for (const [uid, e] of by) { e.via.sort((a, b) => rankOf.get(a)! - rankOf.get(b)!); items.push({ connectorId: e.via[0]!, targetId: uid, uid }); }
      const ch = await this.strength.chances(userId, items);
      const scored = items.map((it, i) => ({ it, c: ch[i]!, e: by.get(it.uid)! })).sort((x, y) => (y.c.score - x.c.score) || asStr(x.e.row.display_name).localeCompare(asStr(y.e.row.display_name)));
      const kept = new Map<string, number>(); const picked: typeof scored = [];
      for (const s of scored) { const n = kept.get(s.it.connectorId) ?? 0; if (n < per) { kept.set(s.it.connectorId, n + 1); picked.push(s); } }
      // the other ways to the people actually shown, each with its own estimate (only for people who have more than one)
      const alt = picked.flatMap((s) => s.e.via.slice(1).map((connectorId) => ({ connectorId, targetId: s.it.uid }))); const altChance = await this.strength.chances(userId, alt);
      const ways = new Map<string, Array<{ id: string; score: number; band: ChanceBand }>>(picked.map((s) => [s.it.uid, [{ id: s.it.connectorId, score: s.c.score, band: s.c.band }]]));
      alt.forEach((a, i) => ways.get(a.targetId)!.push({ id: a.connectorId, score: altChance[i]!.score, band: altChance[i]!.band }));
      for (const w of ways.values()) w.sort((a, b) => (b.score - a.score) || (rankOf.get(a.id)! - rankOf.get(b.id)!));
      const last = picked.length === 0 ? [] : (await this.pool.query(`SELECT DISTINCT ON (target_id) target_id, id, CASE WHEN status IN ('pending_connector','pending_target') AND expires_at <= now() THEN 'expired' ELSE status END AS status, connector_id FROM introduction_requests WHERE requester_id = $1 AND target_id = ANY($2::uuid[])
          AND (status IN ('pending_connector','pending_target') OR decided_at > now() - interval '30 days') ORDER BY target_id, created_at DESC, id DESC`, [userId, picked.map((s) => s.it.uid)])).rows;
      const lastOf = new Map(last.filter((r) => asStr(r.status) !== 'cancelled').map((r) => [asStr(r.target_id), { id: asStr(r.id), state: asStr(r.status) as TreeLatest['state'], introducerId: asStr(r.connector_id) }]));
      const reqs = picked.length === 0 ? [] : (await this.pool.query(`SELECT DISTINCT ON (target_id) target_id, status FROM introduction_requests WHERE requester_id = $1 AND target_id = ANY($2::uuid[]) AND status IN ('pending_connector','pending_target') AND expires_at > now() ORDER BY target_id, created_at DESC`, [userId, picked.map((s) => s.it.uid)])).rows;
      const rq = new Map(reqs.map((r) => [asStr(r.target_id), asStr(r.status) as 'pending_connector' | 'pending_target']));
      const destinations: TreeDestination[] = picked.map((s) => ({ username: asStr(s.e.row.username), displayName: asStr(s.e.row.display_name), avatarUrl: optStr(s.e.row.avatar_url) ?? null, headline: null /* locked until the two are connected, as everywhere else */,
        introducerId: s.it.connectorId, alsoVia: s.e.via.slice(1), chance: { band: s.c.band }, request: rq.has(s.it.uid) ? { state: rq.get(s.it.uid)! } : null,
        routes: ways.get(s.it.uid)!.map((w) => ({ introducerId: w.id, chance: { band: w.band } })), latest: lastOf.get(s.it.uid) ?? null }));
      // private branches: a few people two introductions away, with nothing about the middle person
      const known = new Set(by.keys()); const priv = ids.length === 0 ? [] : (await this.pool.query(`SELECT m.id AS mid, u.id, u.username, u.display_name, u.avatar_url, u.headline FROM unnest($2::uuid[]) AS m(id)
          CROSS JOIN LATERAL (SELECT x.id FROM wcim_trusted_relationships t JOIN users x ON x.id = ${OTHER('t', 'm.id')} WHERE (t.source_user_id = m.id OR t.target_user_id = m.id) AND x.id <> $1 AND ${canConnectThrough('x')} AND NOT wcim_users_blocked(m.id, x.id) LIMIT 25) x
          CROSS JOIN LATERAL (SELECT u2.id, u2.username, u2.display_name, u2.avatar_url, u2.headline FROM wcim_trusted_relationships t2 JOIN users u2 ON u2.id = ${OTHER('t2', 'x.id')}
              WHERE (t2.source_user_id = x.id OR t2.target_user_id = x.id) AND u2.id <> m.id AND u2.id <> $1 AND ${eligibleTarget('u2', '$1')} AND ${NOT_MINE.replace(/u\.id/g, 'u2.id')} LIMIT 8) u
          ORDER BY u.display_name LIMIT 120`, [userId, ids])).rows;
      const privatePaths: TreePrivate[] = []; const seenP = new Set<string>(); const pc = new Map<string, number>();
      for (const r of priv) { const k = asStr(r.id); const mid = asStr(r.mid); if (known.has(k) || seenP.has(k) || (pc.get(mid) ?? 0) >= 2 || privatePaths.length >= 6) continue; seenP.add(k); pc.set(mid, (pc.get(mid) ?? 0) + 1);
        privatePaths.push({ introducerId: mid }); }
      const introducers: TreeIntroducer[] = ranked.map((m) => { const id = asStr(m.id), t = ties.get(id)!; return { id, displayName: asStr(m.display_name), avatarUrl: optStr(m.avatar_url) ?? null, tie: { band: t.band, reasons: t.reasons }, reachable: Number(m.reach), shown: kept.get(id) ?? 0 }; });
      return ok({ me: { displayName: asStr(me.rows[0]?.display_name ?? ''), avatarUrl: optStr(me.rows[0]?.avatar_url) ?? null }, introducers, destinations, privatePaths, more: by.size > picked.length || mids.length > ranked.length });
    });
  }
}
