// Reads the real signals behind connection strength and introduction chance, and applies strength/model.ts.
// PRIVACY: a person sees the reasons for their OWN connections only. For a route they see their own tie, how the introducer handles introductions in general,
// and ONE overall chance band. The connector-to-target tie, the target's acceptance record and the number of people in common with the target feed the band
// but are never returned (no scores, no factors), so the band cannot be used to read someone else's relationships.
import { asStr, type SocialPool } from '../social/db.ts';
import type { Logger } from '../introductions/logger.ts';
import { chanceBand, edgeStrength, routeChance, type ChanceBand, type NodeSignals, type Strength, type TieSignals } from './model.ts';

const LIVE = `r.direction = 'mutual' AND r.verification_status = 'confirmed' AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > now())
  AND r.relationship_type IN ('acquaintance','colleague','classmate','family','community_member')`;
const nbr = (who: string) => `SELECT CASE WHEN r.source_user_id = ${who} THEN r.target_user_id ELSE r.source_user_id END AS n FROM relationships r WHERE ${LIVE} AND (r.source_user_id = ${who} OR r.target_user_id = ${who})`;
const INTRO_BOTH = `p.a IN (i.requester_id, i.connector_id, i.target_id) AND p.b IN (i.requester_id, i.connector_id, i.target_id)`;

export interface RouteInsight {
  you: { band: Strength['band']; reasons: string[] };
  /** null when the path is longer than two steps: it cannot be requested, so there is no chance to estimate. */
  chance: { band: ChanceBand } | null;
}
export interface RouteIn { connectorId: string; hops: number }

export class StrengthService {
  private readonly pool: SocialPool; private readonly logger: Logger | undefined;
  constructor(pool: SocialPool, logger?: Logger) { this.pool = pool; this.logger = logger; }

  private async tieSignals(pairs: Array<[string, string]>): Promise<Map<string, TieSignals>> {
    const out = new Map<string, TieSignals>(); if (pairs.length === 0) return out;
    const a = pairs.map((p) => p[0]), b = pairs.map((p) => p[1]);
    const { rows } = await this.pool.query(`
      SELECT p.a, p.b,
        (SELECT min(r.confirmed_at) FROM relationships r WHERE ${LIVE} AND ((r.source_user_id = p.a AND r.target_user_id = p.b) OR (r.source_user_id = p.b AND r.target_user_id = p.a))) AS since,
        (SELECT r.relationship_type FROM relationships r WHERE ${LIVE} AND ((r.source_user_id = p.a AND r.target_user_id = p.b) OR (r.source_user_id = p.b AND r.target_user_id = p.a)) ORDER BY r.confirmed_at LIMIT 1) AS type,
        EXISTS (SELECT 1 FROM relationships r JOIN relationship_evidence ev ON ev.relationship_id = r.id AND ev.evidence_type = 'verified_identity_link'
                 WHERE ${LIVE} AND ((r.source_user_id = p.a AND r.target_user_id = p.b) OR (r.source_user_id = p.b AND r.target_user_id = p.a))) AS idlink,
        EXISTS (SELECT 1 FROM relationships r JOIN tap_exchanges t ON t.relationship_id = r.id AND t.status IN ('confirmed','completed') AND t.host_confirmed_at IS NOT NULL AND t.guest_confirmed_at IS NOT NULL
                 WHERE ${LIVE} AND ((r.source_user_id = p.a AND r.target_user_id = p.b) OR (r.source_user_id = p.b AND r.target_user_id = p.a))) AS tap,
        (SELECT count(*) FROM (${nbr('p.a')}) x JOIN (${nbr('p.b')}) y ON y.n = x.n JOIN users u ON u.id = x.n AND u.account_status = 'active' WHERE x.n NOT IN (p.a, p.b))::int AS mutuals,
        ((SELECT count(*) FROM community_members x JOIN community_members y ON y.community_id = x.community_id
           WHERE x.user_id = p.a AND y.user_id = p.b AND x.status = 'active' AND y.status = 'active' AND x.show_membership AND y.show_membership)
        + (SELECT count(DISTINCT x.institution_id) FROM profile_universities x JOIN profile_universities y ON y.institution_id = x.institution_id
           WHERE x.user_id = p.a AND y.user_id = p.b AND x.visible AND y.visible))::int AS contexts,
        (SELECT count(*) FROM introduction_requests i WHERE i.status = 'accepted' AND ${INTRO_BOTH})::int AS acc,
        (SELECT count(*) FROM introduction_requests i WHERE i.status = 'accepted' AND ${INTRO_BOTH}
            AND EXISTS (SELECT 1 FROM introduction_outcomes o WHERE o.request_id = i.id AND o.outcome = 'connected'))::int AS conn
      FROM unnest($1::uuid[], $2::uuid[]) AS p(a, b)`, [a, b]);
    const now = Date.now();
    for (const r of rows) {
      out.set(asStr(r.a) + '|' + asStr(r.b), {
        ageDays: r.since ? Math.max(0, Math.floor((now - new Date(r.since as string | Date).getTime()) / 86_400_000)) : null, type: r.type ? asStr(r.type) : null,
        identityLink: r.idlink === true, metInPerson: r.tap === true, mutuals: Number(r.mutuals), sharedContexts: Number(r.contexts), introAccepted: Number(r.acc), introConnected: Number(r.conn),
      });
    }
    return out;
  }

  private async nodeSignals(ids: string[]): Promise<Map<string, NodeSignals>> {
    const out = new Map<string, NodeSignals>(); if (ids.length === 0) return out;
    const { rows } = await this.pool.query(`
      SELECT u.id,
        (SELECT count(*) FROM introduction_requests i WHERE i.connector_id = u.id)::int AS received,
        (SELECT count(*) FROM introduction_requests i WHERE i.connector_id = u.id AND i.connector_accepted_at IS NOT NULL)::int AS agreed,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (i.connector_accepted_at - i.created_at)) / 3600.0)
           FROM introduction_requests i WHERE i.connector_id = u.id AND i.connector_accepted_at IS NOT NULL) AS med,
        (SELECT count(*) FROM introduction_requests i WHERE i.target_id = u.id AND i.connector_accepted_at IS NOT NULL AND i.status IN ('accepted','declined'))::int AS decided,
        (SELECT count(*) FROM introduction_requests i WHERE i.target_id = u.id AND i.status = 'accepted')::int AS accepted,
        EXISTS (SELECT 1 FROM identity_checks c WHERE c.user_id = u.id AND c.status = 'verified' AND c.expires_at > now()) AS idc,
        EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.channel = 'email') AS em
      FROM users u WHERE u.id = ANY($1::uuid[])`, [ids]);
    for (const r of rows) out.set(asStr(r.id), { received: Number(r.received), agreed: Number(r.agreed), medianHours: r.med === null || r.med === undefined ? null : Number(r.med), decided: Number(r.decided), accepted: Number(r.accepted), identityChecked: r.idc === true, emailConfirmed: r.em === true });
    return out;
  }
  private static readonly EMPTY: NodeSignals = { received: 0, agreed: 0, medianHours: null, decided: 0, accepted: 0, identityChecked: false, emailConfirmed: false };
  private static readonly NO_TIE: TieSignals = { ageDays: null, type: null, identityLink: false, metInPerson: false, mutuals: 0, sharedContexts: 0, introAccepted: 0, introConnected: 0 };

  /** Strength of each of the viewer's OWN ties (with the reasons). Keyed by the other person's id. */
  async ties(viewerId: string, otherIds: string[]): Promise<Map<string, Strength>> {
    const ids = [...new Set(otherIds)]; const sig = await this.tieSignals(ids.map((o) => [viewerId, o]));
    return new Map(ids.map((o) => [o, edgeStrength(sig.get(viewerId + '|' + o) ?? StrengthService.NO_TIE)]));
  }

  /** Strength of each of the viewer's own connections, keyed by connection (relationship) id. Only the viewer's own rows are read. */
  async forConnections(viewerId: string, relationshipIds: string[]): Promise<Map<string, Strength>> {
    const out = new Map<string, Strength>(); if (relationshipIds.length === 0) return out;
    const { rows } = await this.pool.query(`SELECT r.id, CASE WHEN r.source_user_id = $1::uuid THEN r.target_user_id ELSE r.source_user_id END AS other
      FROM relationships r WHERE r.id = ANY($2::uuid[]) AND (r.source_user_id = $1::uuid OR r.target_user_id = $1::uuid)`, [viewerId, relationshipIds]);
    const by = await this.ties(viewerId, rows.map((r) => asStr(r.other)));
    for (const r of rows) { const s = by.get(asStr(r.other)); if (s) out.set(asStr(r.id), s); }
    return out;
  }

  /** Overall chance for requester -> connector -> target (internal score and band). */
  async estimate(requesterId: string, connectorId: string, targetId: string): Promise<{ score: number; band: ChanceBand }> {
    const sig = await this.tieSignals([[requesterId, connectorId], [connectorId, targetId], [requesterId, targetId]]);
    const nodes = await this.nodeSignals([connectorId, targetId]);
    const you = edgeStrength(sig.get(requesterId + '|' + connectorId) ?? StrengthService.NO_TIE);
    const ct = edgeStrength(sig.get(connectorId + '|' + targetId) ?? StrengthService.NO_TIE);
    const c = routeChance({ you: you.score, connector: nodes.get(connectorId) ?? StrengthService.EMPTY, connectorTarget: ct.score, target: nodes.get(targetId) ?? StrengthService.EMPTY, youTargetMutuals: (sig.get(requesterId + '|' + targetId) ?? StrengthService.NO_TIE).mutuals });
    return c;
  }

  /** Chance for many (connector, target) pairs at once, for the person's own introducers. Returns band and an internal score used only to order results. */
  async chances(viewerId: string, items: Array<{ connectorId: string; targetId: string }>): Promise<Array<{ score: number; band: ChanceBand }>> {
    if (items.length === 0) return [];
    const pairs: Array<[string, string]> = []; const seen = new Set<string>(); const add = (a: string, b: string) => { const k = a + '|' + b; if (!seen.has(k)) { seen.add(k); pairs.push([a, b]); } };
    for (const i of items) { add(viewerId, i.connectorId); add(i.connectorId, i.targetId); add(viewerId, i.targetId); }
    const sig = await this.tieSignals(pairs); const nodes = await this.nodeSignals([...new Set(items.flatMap((i) => [i.connectorId, i.targetId]))]);
    return items.map((i) => {
      const you = edgeStrength(sig.get(viewerId + '|' + i.connectorId) ?? StrengthService.NO_TIE), ct = edgeStrength(sig.get(i.connectorId + '|' + i.targetId) ?? StrengthService.NO_TIE);
      return routeChance({ you: you.score, connector: nodes.get(i.connectorId) ?? StrengthService.EMPTY, connectorTarget: ct.score, target: nodes.get(i.targetId) ?? StrengthService.EMPTY, youTargetMutuals: (sig.get(viewerId + '|' + i.targetId) ?? StrengthService.NO_TIE).mutuals });
    });
  }

  /** Keep the estimate that was true when a request was made (never shown; used to calibrate the weights later). */
  async remember(requestId: string, requesterId: string, connectorId: string, targetId: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(requestId)) return;
    const e = await this.estimate(requesterId, connectorId, targetId);
    await this.pool.query(`INSERT INTO route_estimates (request_id, band, score) VALUES ($1::uuid, $2, $3) ON CONFLICT DO NOTHING`, [requestId, e.band, e.score]);
  }

  /** Profile photos of the person's own first-step connections (they already see these people in their connections list). */
  async avatars(ids: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>(); if (ids.length === 0) return out;
    const { rows } = await this.pool.query(`SELECT id, avatar_url FROM users WHERE id = ANY($1::uuid[])`, [ids]);
    for (const r of rows) out.set(asStr(r.id), r.avatar_url === null ? null : asStr(r.avatar_url));
    return out;
  }

  /** What the person may see for each route. Longer paths get their own tie only. */
  async routes(viewerId: string, targetId: string, routes: RouteIn[]): Promise<Map<string, RouteInsight & { score: number }>> {
    const out = new Map<string, RouteInsight & { score: number }>(); if (routes.length === 0) return out;
    const cs = [...new Set(routes.map((r) => r.connectorId))];
    const pairs: Array<[string, string]> = [...cs.map((c): [string, string] => [viewerId, c]), ...cs.map((c): [string, string] => [c, targetId]), [viewerId, targetId]];
    const sig = await this.tieSignals(pairs); const nodes = await this.nodeSignals([...cs, targetId]);
    const tgt = nodes.get(targetId) ?? StrengthService.EMPTY, mut = (sig.get(viewerId + '|' + targetId) ?? StrengthService.NO_TIE).mutuals;
    for (const r of routes) {
      const you = edgeStrength(sig.get(viewerId + '|' + r.connectorId) ?? StrengthService.NO_TIE);
      const con = nodes.get(r.connectorId) ?? StrengthService.EMPTY;
      let chance: RouteInsight['chance'] = null, score = 0;
      if (r.hops === 2) {
        const ct = edgeStrength(sig.get(r.connectorId + '|' + targetId) ?? StrengthService.NO_TIE);
        const c = routeChance({ you: you.score, connector: con, connectorTarget: ct.score, target: tgt, youTargetMutuals: mut }); chance = { band: c.band }; score = c.score;
      }
      out.set(r.connectorId, { you: { band: you.band, reasons: you.reasons }, chance, score });
    }
    return out;
  }
}
export { chanceBand };
