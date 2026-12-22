// Who you could be introduced to, and through whom. The one source for the Introduction page: suggestions, search, and the ways to each person.
//
// WHO IS SHOWN   the same rules as everywhere else (discovery/eligibility.ts): findable, active, not blocked either way, not restricted. A suggestion must also be someone an introduction can really
//                reach right now: the middle person takes introductions, both connections allow it, and the target is not barred from introductions. The request itself is checked again when it is
//                sent and at each yes (introductions/service.ts); being shown here is never permission.
// WHAT IS SHOWN  name, picture, username, and at most two things you have in common that THEY chose to show. Everything else about a profile stays locked until the two of you are connected, so the
//                headline is not sent. The middle person is always someone you already know. Nobody further away is named or counted.
// ORDER          what you have in common, then how likely the introduction is (strength/model.ts). Never how many connections someone has, and never how many people you both know.
import { BaseService, optStr, validIds } from '../trust/common.ts';
import { canConnectThrough, eligibleTarget, INTRO_BARRING_RESTRICTIONS } from '../discovery/eligibility.ts';
import { SHARED_COMMUNITY } from '../discovery/opportunities.ts';
import { likeEscape, normText } from '../discovery/terms.ts';
import { asStr, fail, ok, type Out } from '../social/db.ts';
import type { StrengthService } from '../strength/service.ts';
import type { ChanceBand } from '../strength/model.ts';

export type RequestState = 'pending_connector' | 'pending_target' | 'accepted' | 'declined' | 'expired';
export interface IntroRoute { introducerId: string; chance: ChanceBand }
export interface IntroPerson {
  username: string; displayName: string; avatarUrl: string | null;
  /** direct: you are connected. route: someone you know can introduce you. none: no way right now. */ link: 'direct' | 'route' | 'none';
  /** At most two short facts, only from what this person chose to show. */ why: string[];
  /** Best first. */ routes: IntroRoute[];
  /** Your own newest request to them: open, or closed in the last 30 days. */ latest: { id: string; state: RequestState; introducerId: string } | null;
}
export interface Introducer { id: string; displayName: string; avatarUrl: string | null }
export interface IntroPeople { me: { displayName: string; avatarUrl: string | null }; people: IntroPerson[]; introducers: Introducer[]; /** How many people you are connected to. */ connections: number; /** Everyone reachable, including those not in this list. */ total: number; /** Introductions are switched off for your own account by a decision (Profile, Verification, Help). */ paused: boolean }

export const MAX_SHOWN = 60, POOL = 120, MAX_FOUND = 12, MAX_WAYS = 6;
const NOT_BARRED = `NOT wcim_has_restriction(u.id, ${INTRO_BARRING_RESTRICTIONS})`;
/** Everyone you are connected to, whether or not that connection carries introductions: someone you already know is never "a person you could meet". */
const KNOWN = `known AS MATERIALIZED (SELECT CASE WHEN r.source_user_id = $1 THEN r.target_user_id ELSE r.source_user_id END AS id FROM relationships r
    WHERE (r.source_user_id = $1 OR r.target_user_id = $1) AND r.direction = 'mutual' AND r.verification_status = 'confirmed' AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > now()))`;
/** The people you know who can introduce you, and whom each of them knows. wcim_trusted_relationships already means: confirmed by both, both allow introductions, nobody blocked or suspended. */
const WAYS = `mids AS MATERIALIZED (SELECT m.id FROM (SELECT target_user_id AS id FROM wcim_trusted_relationships WHERE source_user_id = $1 UNION SELECT source_user_id FROM wcim_trusted_relationships WHERE target_user_id = $1) t JOIN users m ON m.id = t.id WHERE ${canConnectThrough('m')}),
  steps AS MATERIALIZED (SELECT m.id AS mid, b.target_user_id AS uid FROM mids m JOIN wcim_trusted_relationships b ON b.source_user_id = m.id UNION SELECT m.id, b.source_user_id FROM mids m JOIN wcim_trusted_relationships b ON b.target_user_id = m.id),
  ways AS MATERIALIZED (SELECT s.uid, array_agg(s.mid) AS via FROM steps s WHERE s.uid <> $1 AND NOT EXISTS (SELECT 1 FROM known k WHERE k.id = s.uid) GROUP BY s.uid)`;
/** What the viewer and this person have in common, each only if the person shows it. $2 = the viewer's interests (lower case), $3 = the viewer's industry (lower case). */
const COMMON = `(SELECT i.name FROM profile_universities a JOIN profile_universities b ON b.institution_id = a.institution_id AND b.user_id = u.id AND b.visible JOIN institutions i ON i.id = a.institution_id AND i.status = 'approved' WHERE a.user_id = $1 ORDER BY lower(i.name) LIMIT 1) AS university,
  ${SHARED_COMMUNITY} AS community,
  CASE WHEN pd.show_interests THEN ARRAY(SELECT i FROM unnest(pd.interests) i WHERE lower(i) = ANY($2::text[])) ELSE '{}' END AS interests,
  CASE WHEN pd.show_background AND $3::text IS NOT NULL AND lower(btrim(pd.industry)) = $3 THEN pd.industry END AS industry`;

type Row = Record<string, unknown>;
const facts = (r: Row): string[] => {
  const out: string[] = [], likes = (r.interests as string[] | null) ?? [];
  if (r.university) out.push(`You both list ${asStr(r.university)}`);
  if (r.community) out.push(`You’re both in ${asStr(r.community)}`);
  if (likes.length) out.push(`You both like ${likes.slice(0, 2).join(' and ')}`);
  if (r.industry) out.push(`You both work in ${asStr(r.industry)}`);
  return out;
};
/** How much there is in common, 0 to 1. Small on purpose: these are things people say about themselves. */
export const relevance = (r: { university: boolean; community: boolean; interests: number; industry: boolean; liked: boolean }): number =>
  Math.min(1, (r.university ? 0.4 : 0) + (r.community ? 0.4 : 0) + Math.min(r.interests, 2) * 0.2 + (r.industry ? 0.2 : 0) + (r.liked ? 0.2 : 0));

export class IntroPeopleService extends BaseService {
  private readonly strength: StrengthService;
  constructor(pool: ConstructorParameters<typeof BaseService>[0], strength: StrengthService, logger?: ConstructorParameters<typeof BaseService>[1]) { super(pool, logger); this.strength = strength; }

  /** Suggestions, or with `q` the people whose name, username, university, community, interest or skill (only what each shows) starts with it: also those you know and those nobody can introduce you to yet. */
  async people(userId: string, q?: string): Promise<Out<IntroPeople>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const term = q === undefined ? null : normText(q.replace(/^\s*@/, ''));
    const handle = (q ?? '').normalize('NFKC').trim().replace(/^@/, '').toLowerCase(); // a username keeps its dots and underscores
    if (term !== null && term.length < 2) return fail('INVALID_INPUT');
    return this.guard('intro.people', async () => {
      const mine = (await this.pool.query(`SELECT u.display_name, u.avatar_url, pd.interests, pd.industry, wcim_has_restriction(u.id, ${INTRO_BARRING_RESTRICTIONS}) AS paused FROM users u LEFT JOIN profile_discovery pd ON pd.user_id = u.id WHERE u.id = $1`, [userId])).rows[0];
      if (!mine) return fail('NOT_FOUND');
      const likes = ((mine.interests as string[] | null) ?? []).map((x) => x.toLowerCase()), work = optStr(mine.industry)?.trim().toLowerCase() || null;
      const rows = (term === null
        ? await this.pool.query(`WITH ${KNOWN}, ${WAYS}, c AS (
              SELECT u.id, u.username, u.display_name, u.avatar_url, w.via, false AS direct, ${COMMON}, EXISTS (SELECT 1 FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND g.kind = 'relevant' AND g.created_at > now() - interval '180 days') AS liked
                FROM ways w JOIN users u ON u.id = w.uid LEFT JOIN profile_discovery pd ON pd.user_id = u.id
               WHERE ${eligibleTarget('u', '$1')} AND ${NOT_BARRED}
                 AND NOT EXISTS (SELECT 1 FROM recommendation_dismissals x WHERE x.user_id = $1 AND x.other_user_id = u.id AND x.created_at > now() - interval '90 days')
                 AND NOT EXISTS (SELECT 1 FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND g.kind IN ('hide','not_interested','know_them') AND g.created_at > now() - interval '90 days'))
            SELECT c.*, count(*) OVER ()::int AS total, (SELECT count(*)::int FROM known) AS connections FROM c
             ORDER BY (c.university IS NOT NULL)::int * 2 + (c.community IS NOT NULL)::int * 2 + LEAST(cardinality(c.interests), 2) + (c.industry IS NOT NULL)::int + c.liked::int DESC, md5(c.id::text || $1::text) LIMIT ${POOL}`, [userId, likes, work])
        : await this.pool.query(`WITH ${KNOWN}, ${WAYS}, hit AS (
              SELECT u.id, (u.username = $4) AS exact, (wcim_norm_text(u.display_name) LIKE ' ' || $5 || '%' OR u.username LIKE $6 || '%') AS starts, (wcim_norm_text(u.display_name) LIKE '% ' || $5 || '%') AS named,
                (SELECT i.name FROM profile_universities p JOIN institutions i ON i.id = p.institution_id AND i.status = 'approved' WHERE p.user_id = u.id AND p.visible AND wcim_norm_text(i.name) LIKE '% ' || $5 || '%' ORDER BY lower(i.name) LIMIT 1) AS f_university,
                (SELECT k.name FROM community_members m JOIN communities k ON k.id = m.community_id AND k.status = 'approved' WHERE m.user_id = u.id AND m.status = 'active' AND m.show_membership AND wcim_norm_text(k.name) LIKE '% ' || $5 || '%' ORDER BY lower(k.name) LIMIT 1) AS f_community,
                (SELECT x FROM unnest(CASE WHEN pd.show_interests THEN pd.interests ELSE '{}' END || CASE WHEN pd.show_skills THEN pd.skills ELSE '{}' END) x WHERE wcim_norm_text(x) LIKE '% ' || $5 || '%' LIMIT 1) AS f_interest
                FROM users u LEFT JOIN profile_discovery pd ON pd.user_id = u.id WHERE ${eligibleTarget('u', '$1')})
            SELECT u.id, u.username, u.display_name, u.avatar_url, CASE WHEN ${NOT_BARRED} THEN w.via END AS via, EXISTS (SELECT 1 FROM known k WHERE k.id = u.id) AS direct, ${COMMON}, h.f_university, h.f_community, h.f_interest, false AS liked,
                   (SELECT count(*)::int FROM known) AS connections, 0 AS total
              FROM hit h JOIN users u ON u.id = h.id LEFT JOIN profile_discovery pd ON pd.user_id = u.id LEFT JOIN ways w ON w.uid = u.id
             WHERE h.exact OR h.starts OR h.named OR h.f_university IS NOT NULL OR h.f_community IS NOT NULL OR h.f_interest IS NOT NULL
             ORDER BY h.exact DESC, h.starts DESC, h.named DESC, (w.via IS NOT NULL) DESC, lower(u.display_name), u.username LIMIT ${MAX_FOUND}`, [userId, likes, work, handle, likeEscape(term), likeEscape(handle)])).rows;
      const ways = rows.flatMap((r) => ((r.via as string[] | null) ?? []).slice().sort().slice(0, MAX_WAYS).map((m) => ({ connectorId: asStr(m), targetId: asStr(r.id) })));
      const chances = await this.strength.chances(userId, ways), routes = new Map<string, Array<IntroRoute & { score: number }>>();
      ways.forEach((w, i) => { const l = routes.get(w.targetId) ?? []; l.push({ introducerId: w.connectorId, chance: chances[i]!.band, score: chances[i]!.score }); routes.set(w.targetId, l); });
      for (const l of routes.values()) l.sort((a, b) => b.score - a.score || a.introducerId.localeCompare(b.introducerId));
      let list = rows.map((r) => ({ r, l: routes.get(asStr(r.id)) ?? [], rel: relevance({ university: !!r.university, community: !!r.community, interests: ((r.interests as string[] | null) ?? []).length, industry: !!r.industry, liked: r.liked === true }) }));
      if (term === null) list = list.map((x) => ({ x, s: x.rel * 0.6 + (x.l[0]?.score ?? 0) * 0.4 })).sort((a, b) => b.s - a.s || asStr(a.x.r.display_name).localeCompare(asStr(b.x.r.display_name))).slice(0, MAX_SHOWN).map((v) => v.x);
      const shown = list.map((x) => asStr(x.r.id)), used = [...new Set(list.flatMap((x) => x.l.map((w) => w.introducerId)))];
      const [who, last, count] = await Promise.all([
        used.length ? this.pool.query(`SELECT id, display_name, avatar_url FROM users WHERE id = ANY($1::uuid[])`, [used]) : { rows: [] as Row[] },
        shown.length ? this.pool.query(`SELECT DISTINCT ON (target_id) target_id, id, connector_id, CASE WHEN status IN ('pending_connector','pending_target') AND expires_at <= now() THEN 'expired' ELSE status END AS status FROM introduction_requests WHERE requester_id = $1 AND target_id = ANY($2::uuid[])
            AND (status IN ('pending_connector','pending_target') OR decided_at > now() - interval '30 days') ORDER BY target_id, created_at DESC, id DESC`, [userId, shown]) : { rows: [] as Row[] },
        rows.length ? { rows: [{ n: rows[0]!.connections }] } : this.pool.query(`WITH ${KNOWN} SELECT count(*)::int AS n FROM known`, [userId]),
      ]);
      const latest = new Map(last.rows.filter((r) => asStr(r.status) !== 'cancelled').map((r) => [asStr(r.target_id), { id: asStr(r.id), state: asStr(r.status) as RequestState, introducerId: asStr(r.connector_id) }]));
      if (term === null) { const done = (x: { r: Row }): number => (['pending_connector', 'pending_target', 'accepted', 'declined'].includes(latest.get(asStr(x.r.id))?.state ?? '') ? 1 : 0); list.sort((a, b) => done(a) - done(b)); } // people you can still ask come first; the order within each half stays
      const people = list.map(({ r, l }): IntroPerson => {
        const direct = r.direct === true, why = facts(r);
        if (term !== null && !why.length) { if (r.f_university) why.push(`Lists ${asStr(r.f_university)}`); else if (r.f_community) why.push(`Member of ${asStr(r.f_community)}`); else if (r.f_interest) why.push(`Lists ${asStr(r.f_interest)}`); }
        return { username: asStr(r.username), displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), link: direct ? 'direct' : l.length ? 'route' : 'none', why: why.slice(0, 2), routes: direct ? [] : l.map(({ introducerId, chance }) => ({ introducerId, chance })), latest: latest.get(asStr(r.id)) ?? null };
      });
      return ok({ me: { displayName: asStr(mine.display_name), avatarUrl: optStr(mine.avatar_url) }, people, introducers: who.rows.map((r) => ({ id: asStr(r.id), displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url) })), connections: Number(count.rows[0]?.n ?? 0), total: term === null ? Number(rows[0]?.total ?? 0) : people.length, paused: mine.paused === true });
    });
  }
}
