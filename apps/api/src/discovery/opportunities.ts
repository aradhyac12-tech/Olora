// Slice 5.5: self-declared discovery information, "people worth knowing" with a reason for every suggestion, need-based search, and an on-demand weekly summary.
// Everything here is deterministic (keyword and relationship rules). There is no AI or semantic matching, and nothing is invented: no reason, no person, no number.
import { BaseService, iso, metric, optStr, validIds } from '../trust/common.ts';
import { eligibleTarget, canConnectThrough } from './eligibility.ts';
import { asStr, fail, ok, type Out } from '../social/db.ts';
import { NOT_CUT } from '../introductions/service.ts';
import { expandedTerms, hasAny, likeEscape, normText, words } from './terms.ts';

export const NEEDS = { career: ['career', 'job', 'jobs', 'hiring', 'recruit', 'recruiter', 'recruiting', 'recruitment'], education: ['education', 'study', 'university', 'teacher', 'research', 'researcher'],
  business: ['business', 'startup', 'startups', 'founder', 'founders', 'sales'], projects: ['project', 'projects', 'build', 'builder', 'product'], expertise: ['expert', 'experts', 'expertise', 'specialist', 'specialists', 'consultant', 'consulting', 'consult'],
  mentorship: ['mentor', 'mentors', 'mentoring', 'mentorship', 'coach', 'coaching', 'guide'], collaboration: ['collaborate', 'collaboration', 'collaborator', 'collaborators', 'collaborating', 'partner', 'partners', 'partnership', 'together'],
  skills: [], networking: [] } as const;
export type Need = keyof typeof NEEDS;
/** Words worth matching, whole words only. Short technical terms (AI, ML, UX, C, Go, JS, C++, C#, .NET …) are kept; ordinary short words are not. Aliases are added by expandedTerms(). See terms.ts. */
export const tokens = (text: string): string[] => words(text).slice(0, 8);
const clean = (xs: string[]): string[] => [...new Set(xs.map((x) => x.normalize('NFKC').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 1 && x.length <= 40))].slice(0, 10);

export interface Discovery { skills: string[]; interests: string[]; canHelp: string | null; wantsToMeet: string | null; industry: string | null; education: string | null; experience: string | null; showBackground: boolean; showSkills: boolean; showInterests: boolean; showCanHelp: boolean; showWants: boolean }
export interface Reason { kind: 'path' | 'community' | 'university' | 'interest' | 'skill' | 'help' | 'headline' | 'background' | 'discoverable'; text: string; selfDeclared: boolean }
export interface Suggestion { tier?: 'personalized' | 'discoverable'; displayName: string; avatarUrl: string | null; username: string; headline: string | null; reasons: Reason[] }
export interface JournalEvent { kind: 'first_connection' | 'connection_confirmed' | 'introduction_requested' | 'introduction_completed' | 'community_joined'; at: string; name: string | null }
export interface Week { newConnections: number; introductionsCompleted: number; introductionsWaiting: number; invitationsAccepted: number; communitiesJoined: number; since: string }

export interface ExplorePerson { username: string; displayName: string; avatarUrl: string | null; headline: string | null; degree: 2 | 3; mutuals: number; through: string[] }
export interface ExploreResult { via: { username: string; displayName: string; degree: 1 | 2 } | null; people: ExplorePerson[]; total: number; hasMore: boolean; nextCursor: string | null }
export interface NetworkInsights { total: number; last30: number; last90: number; introReady: number; byType: Array<{ type: string; count: number }>; byMonth: Array<{ month: string; count: number }>; communities: Array<{ name: string; connections: number }> }
const VISIBLE = `${eligibleTarget('u', '$1')}
  AND NOT EXISTS (SELECT 1 FROM relationships d WHERE d.direction = 'mutual' AND d.verification_status = 'confirmed' AND d.revoked_at IS NULL AND (d.expires_at IS NULL OR d.expires_at > now())
      AND ((d.source_user_id = $1 AND d.target_user_id = u.id) OR (d.target_user_id = $1 AND d.source_user_id = u.id)))`; // anyone already connected, also when introductions through that connection are paused
/** A request between the two is waiting for an answer: suggesting them again would only confuse. */
const NOT_PENDING = `NOT EXISTS (SELECT 1 FROM relationships p WHERE p.revoked_at IS NULL AND p.verification_status = 'unverified' AND (p.expires_at IS NULL OR p.expires_at > now())
  AND ((p.source_user_id = $1 AND p.target_user_id = u.id) OR (p.target_user_id = $1 AND p.source_user_id = u.id)))`;
/** A university both people put on their own profile and show. Self-declared: it is a reason to look, never proof. */
const SHARED_UNIVERSITY = `(SELECT i.name FROM profile_universities a JOIN profile_universities b ON b.institution_id = a.institution_id AND b.user_id = u.id AND b.visible JOIN institutions i ON i.id = a.institution_id WHERE a.user_id = $1 ORDER BY a.current DESC, i.name LIMIT 1)`;
export const VIA_PATH = `EXISTS (SELECT 1 FROM wcim_trusted_relationships a
    JOIN users m ON m.id = CASE WHEN a.source_user_id = $1 THEN a.target_user_id ELSE a.source_user_id END
    JOIN wcim_trusted_relationships b ON (b.source_user_id = m.id AND b.target_user_id = u.id) OR (b.target_user_id = m.id AND b.source_user_id = u.id)
   WHERE (a.source_user_id = $1 OR a.target_user_id = $1) AND m.id <> u.id AND ${canConnectThrough('m')}
     AND NOT wcim_users_blocked(m.id, u.id) AND NOT wcim_users_blocked(m.id, $1))`;
/** The same set VIA_PATH tests row by row, computed once per request: everyone one confirmed relationship beyond a middle member who is active, accepts introductions and is not blocked either way.
 *  Evaluating VIA_PATH per candidate row walked the viewer's relationships and the view's confirmation counts again for every row (measured: the dominant cost, see docs/benchmarks). Equivalence is tested in tests/pg/discovery.viapath.integration.test.ts. */
export const VIA_SET = `via AS MATERIALIZED (
  SELECT DISTINCT CASE WHEN b.source_user_id = m.id THEN b.target_user_id ELSE b.source_user_id END AS id
    FROM wcim_trusted_relationships a
    JOIN users m ON m.id = CASE WHEN a.source_user_id = $1 THEN a.target_user_id ELSE a.source_user_id END
    JOIN wcim_trusted_relationships b ON b.source_user_id = m.id OR b.target_user_id = m.id
   WHERE (a.source_user_id = $1 OR a.target_user_id = $1) AND ${canConnectThrough('m')}
     AND NOT wcim_users_blocked(m.id, $1) AND NOT wcim_users_blocked(m.id, CASE WHEN b.source_user_id = m.id THEN b.target_user_id ELSE b.source_user_id END))`;
export const SHARED_COMMUNITY = `(SELECT k.name FROM community_members mv JOIN community_members mt ON mt.community_id = mv.community_id AND mt.user_id = u.id AND mt.status = 'active' AND mt.show_membership
    JOIN communities k ON k.id = mv.community_id AND k.status = 'approved' WHERE mv.user_id = $1 AND mv.status = 'active' ORDER BY lower(k.name) LIMIT 1)`;

/** One discovery row as the API shape. A missing row is the all-default profile (nothing shown). */
function toDiscovery(r: Record<string, unknown> | undefined): Discovery {
  return { skills: (r?.skills as string[]) ?? [], interests: (r?.interests as string[]) ?? [], canHelp: optStr(r?.can_help), wantsToMeet: optStr(r?.wants_to_meet), industry: optStr(r?.industry), education: optStr(r?.education), experience: optStr(r?.experience), showBackground: r?.show_background === true,
        showSkills: r?.show_skills === true, showInterests: r?.show_interests === true, showCanHelp: r?.show_can_help === true, showWants: r?.show_wants === true };
}

export class OpportunityService extends BaseService {
  async mine(userId: string): Promise<Out<Discovery>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.mine', async () => {
      const { rows } = await this.pool.query('SELECT * FROM profile_discovery WHERE user_id = $1', [userId]);
      return ok(toDiscovery(rows[0]));
    });
  }

  async save(userId: string, p: Partial<Discovery>): Promise<Out<Discovery>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const text = (v: string | null | undefined) => (v === undefined ? undefined : v === null || v.trim() === '' ? null : v.normalize('NFKC').trim().slice(0, 300));
    return this.tx<Discovery>('opp.save', async (c) => {
      // The row is created if needed, then read and locked through THIS transaction, so two saves for one person run one after the other and each merges into the other's result.
      await c.query('INSERT INTO profile_discovery (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
      const locked = await c.query('SELECT * FROM profile_discovery WHERE user_id = $1 FOR UPDATE', [userId]);
      const cur = toDiscovery(locked.rows[0]);
      const n = { ...cur, ...(p.skills ? { skills: clean(p.skills) } : {}), ...(p.interests ? { interests: clean(p.interests) } : {}),
        ...(p.canHelp !== undefined ? { canHelp: text(p.canHelp)! ?? null } : {}), ...(p.wantsToMeet !== undefined ? { wantsToMeet: text(p.wantsToMeet)! ?? null } : {}),
        ...(p.industry !== undefined ? { industry: text(p.industry) ?? null } : {}), ...(p.education !== undefined ? { education: text(p.education) ?? null } : {}), ...(p.experience !== undefined ? { experience: text(p.experience) ?? null } : {}), ...(p.showBackground !== undefined ? { showBackground: p.showBackground } : {}),
        ...(p.showSkills !== undefined ? { showSkills: p.showSkills } : {}), ...(p.showInterests !== undefined ? { showInterests: p.showInterests } : {}),
        ...(p.showCanHelp !== undefined ? { showCanHelp: p.showCanHelp } : {}), ...(p.showWants !== undefined ? { showWants: p.showWants } : {}) };
      await c.query(`INSERT INTO profile_discovery (user_id, skills, interests, can_help, wants_to_meet, show_skills, show_interests, show_can_help, show_wants, industry, education, experience, show_background) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT (user_id) DO UPDATE SET skills = EXCLUDED.skills, interests = EXCLUDED.interests, can_help = EXCLUDED.can_help, wants_to_meet = EXCLUDED.wants_to_meet,
          show_skills = EXCLUDED.show_skills, show_interests = EXCLUDED.show_interests, show_can_help = EXCLUDED.show_can_help, show_wants = EXCLUDED.show_wants, industry = EXCLUDED.industry, education = EXCLUDED.education, experience = EXCLUDED.experience, show_background = EXCLUDED.show_background, updated_at = now()`,
        [userId, n.skills, n.interests, n.canHelp, n.wantsToMeet, n.showSkills, n.showInterests, n.showCanHelp, n.showWants, n.industry, n.education, n.experience, n.showBackground]);
      return ok(n);
    });
  }

  /** People worth knowing. With no query: people reachable through confirmed relationships, shared communities, or shared stated interests. With a query: only people whose published words match. */
  async people(viewerId: string, o: { need?: Need; q?: string; limit?: number; exclude?: string[] }): Promise<Out<{ people: Suggestion[]; discoverable: Suggestion[]; searched: boolean; terms: string[] }>> {
    if (!validIds(viewerId)) return fail('NOT_FOUND');
    const terms = [...new Set([...(o.q ? expandedTerms(o.q) : []), ...(o.need ? NEEDS[o.need] : [])])].slice(0, 48).map((t) => likeEscape(normText(t))).filter((t) => t.length > 0), searched = terms.length > 0;
    return this.guard('opp.people', async () => {
      const me = await this.pool.query('SELECT interests, wants_to_meet FROM profile_discovery WHERE user_id = $1', [viewerId]);
      const myInterests = ((me.rows[0]?.interests as string[]) ?? []).map((x) => x.toLowerCase());
      const wants = expandedTerms(optStr(me.rows[0]?.wants_to_meet) ?? '').map((t) => likeEscape(normText(t)));
      const fewer = new Set(((await this.pool.query('SELECT fewer FROM recommendation_preferences WHERE user_id = $1', [viewerId])).rows[0]?.fewer as string[] | undefined) ?? []);
      // Candidates are chosen by relevance IN THE DATABASE (a signal is required), not by sign-up date: the first 300 newest accounts are not the 300 best.
      // Ties go to whoever has been shown least recently, so suggestions rotate. In browse mode people the viewer dismissed in the last 90 days are left out.
      const HAY = `lower(concat_ws(' ', u.headline, CASE WHEN pd.show_skills THEN array_to_string(pd.skills, ' ') END, CASE WHEN pd.show_interests THEN array_to_string(pd.interests, ' ') END,
        CASE WHEN pd.show_can_help THEN pd.can_help END, CASE WHEN pd.show_background THEN concat_ws(' ', pd.industry, pd.education, pd.experience) END))`;
      const OFFER = `lower(concat_ws(' ', CASE WHEN pd.show_skills THEN array_to_string(pd.skills, ' ') END, CASE WHEN pd.show_can_help THEN pd.can_help END))`;
      const { rows } = await this.pool.query(
        `WITH ${VIA_SET}, c AS (
           SELECT u.id, u.display_name, u.avatar_url, u.username, u.headline, (u.id IN (SELECT id FROM via)) AS via_path, ${SHARED_COMMUNITY} AS shared_community, ${SHARED_UNIVERSITY} AS shared_university,
                  CASE WHEN pd.show_skills THEN pd.skills ELSE '{}' END AS skills, CASE WHEN pd.show_interests THEN pd.interests ELSE '{}' END AS interests,
                  CASE WHEN pd.show_can_help THEN pd.can_help END AS can_help, CASE WHEN pd.show_wants THEN pd.wants_to_meet END AS wants,
                  CASE WHEN pd.show_background THEN concat_ws(' ', pd.industry, pd.education, pd.experience) END AS background,
                  (pd.show_interests AND EXISTS (SELECT 1 FROM unnest(pd.interests) i WHERE lower(i) = ANY($2::text[]))) AS shared_interest,
                  EXISTS (SELECT 1 FROM unnest($3::text[]) w WHERE wcim_norm_text(${HAY}) LIKE '% ' || w || ' %') AS term_hit,
                  EXISTS (SELECT 1 FROM unnest($4::text[]) w WHERE wcim_norm_text(${OFFER}) LIKE '% ' || w || ' %') AS offer_hit,
                  ex.last_shown_at, (SELECT g.kind FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND g.kind = 'relevant' AND g.created_at > now() - interval '180 days') AS liked
             FROM users u LEFT JOIN profile_discovery pd ON pd.user_id = u.id LEFT JOIN recommendation_exposure ex ON ex.user_id = $1 AND ex.other_user_id = u.id
            WHERE ${VISIBLE}
              AND ($5::boolean OR ${NOT_PENDING})
              AND ($5::boolean OR NOT EXISTS (SELECT 1 FROM recommendation_dismissals x WHERE x.user_id = $1 AND x.other_user_id = u.id AND x.created_at > now() - interval '90 days'))
              AND ($5::boolean OR NOT EXISTS (SELECT 1 FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND (
                    (g.kind IN ('hide','not_interested') AND g.created_at > now() - interval '90 days') OR (g.kind = 'know_them' AND g.created_at > now() - interval '365 days') OR (g.kind = 'not_relevant' AND g.created_at > now() - interval '30 days')))))
         SELECT * FROM c WHERE CASE WHEN $5::boolean THEN term_hit ELSE (via_path OR shared_community IS NOT NULL OR shared_university IS NOT NULL OR shared_interest OR offer_hit) END
          ORDER BY (via_path::int * 3 + (shared_community IS NOT NULL)::int * 2 + (shared_university IS NOT NULL)::int * 2 + shared_interest::int + term_hit::int * 3 + offer_hit::int * 2) DESC, last_shown_at ASC NULLS FIRST, id LIMIT 300`,
        [viewerId, myInterests, terms, wants, searched]);
      const scored: Array<{ s: Suggestion; score: number; shown: number; id: string }> = [];
      for (const r of rows) {
        const reasons: Reason[] = []; let score = 0;
        const skills = (r.skills as string[]), interests = (r.interests as string[]), help = optStr(r.can_help), headline = optStr(r.headline);
        const hay = (t: string) => (hasAny(t, terms) ? terms : []);
        const skillHits = skills.filter((k) => hay(k).length), interestHits = interests.filter((k) => hay(k).length);
        const helpHits = help && hay(help).length ? help : null, headHits = headline && hay(headline).length ? headline : null;
        const bg = optStr(r.background), bgHit = bg && hay(bg).length ? bg : null;
        if (searched) {
          if (!skillHits.length && !interestHits.length && !helpHits && !headHits && !bgHit) continue;
          if (bgHit) { reasons.push({ kind: 'background', text: 'Their stated industry, education or experience matches', selfDeclared: true }); score += 2; }
          if (skillHits.length) { reasons.push({ kind: 'skill', text: `Lists ${skillHits.slice(0, 3).join(', ')} as a skill`, selfDeclared: true }); score += 3 * skillHits.length; }
          if (interestHits.length) { reasons.push({ kind: 'interest', text: `Lists ${interestHits.slice(0, 3).join(', ')} as an interest`, selfDeclared: true }); score += 2; }
          if (helpHits) { reasons.push({ kind: 'help', text: 'Says they can help with something that matches', selfDeclared: true }); score += 2; }
          if (headHits) { reasons.push({ kind: 'headline', text: 'Their headline mentions it', selfDeclared: true }); score += 1; }
        } else {
          const shared = interests.filter((k) => myInterests.includes(k.toLowerCase()));
          if (shared.length) { reasons.push({ kind: 'interest', text: `You are both interested in ${shared.slice(0, 2).join(' and ')}`, selfDeclared: true }); score += 1; }
        }
        if (!searched && r.offer_hit === true) { const w = wants.filter((x) => hasAny([...skills, help ?? ''].join(' '), [x])); if (w.length) { reasons.push({ kind: 'skill', text: `Can help with ${w.slice(0, 2).join(' and ')}`, selfDeclared: true }); score += 2; } }
        if (r.via_path === true) { reasons.push({ kind: 'path', text: 'You both know someone in common', selfDeclared: false }); score += 3; }
        if (r.shared_community) { reasons.push({ kind: 'community', text: `You are both in ${asStr(r.shared_community)}`, selfDeclared: false }); score += 2; }
        if (r.shared_university) { reasons.push({ kind: 'university', text: `Also at ${asStr(r.shared_university)}`, selfDeclared: true }); score += 2; }
        if (!reasons.length) continue;
        if (r.liked === 'relevant') score += 2; // they said this kind of match was useful: a small, temporary lift. It never adds a reason that is not true.
        for (const k of new Set(reasons.map((x) => x.kind))) if (fewer.has(k)) score -= 2; // "show fewer like this": lowered, never removed, so a strong match can still appear
        scored.push({ score, shown: r.last_shown_at instanceof Date ? r.last_shown_at.getTime() : 0, id: asStr(r.id), s: { tier: 'personalized', displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), username: asStr(r.username), headline: null /* locked until connected, as everywhere else */, reasons } });
      }
      scored.sort((a, b) => b.score - a.score || a.shown - b.shown || a.s.displayName.localeCompare(b.s.displayName)); // equal score: least recently shown first (never shown = 0), so a long list rotates instead of always showing the same names
      if (searched) await metric(this.pool, 'discovery_search_performed').catch(() => undefined); // an aggregate daily count only: no query text, no person
      // Diversity: no single kind of reason (and no single community) fills the list; the rest of the strong matches follow when there is room.
      const picked: Array<{ s: Suggestion; score: number; id: string }> = [], rest: typeof picked = [], seen = new Map<string, number>();
      for (const x of scored as Array<{ s: Suggestion; score: number; id: string }>) { const key = searched ? 'q' : x.s.reasons[0]!.kind + (x.s.reasons[0]!.kind === 'community' ? x.s.reasons[0]!.text : ''); const n = seen.get(key) ?? 0;
        if (n < (fewer.has(x.s.reasons[0]!.kind) ? 1 : 4) && picked.length < 12) { picked.push(x); seen.set(key, n + 1); } else rest.push(x); }
      for (const x of rest) if (picked.length < 12) picked.push(x);
      // Tier 2: other eligible members, honestly labelled. Only when browsing (a search shows only matches). Same eligibility rule and same private-feedback rules as tier 1, plus: nobody with a live
      // pending request in either direction (so the card never invites a duplicate), nobody already listed above, nobody the page was told to skip. Ordered for fairness, not popularity:
      // least shown first (new members have never been shown, so they come first), then least recently shown, then a more complete profile, then a stable per-viewer hash.
      let discoverable: Suggestion[] = [];
      const lim = Math.min(Math.max(Math.trunc(o.limit ?? 12), 1), 24), skip = [...new Set((o.exclude ?? []).map((x) => String(x).toLowerCase()))].slice(0, 80);
      if (!searched) {
        const got = await this.pool.query(
          `SELECT u.id, u.display_name, u.avatar_url, u.username, u.headline FROM users u LEFT JOIN profile_discovery pd ON pd.user_id = u.id LEFT JOIN recommendation_exposure ex ON ex.user_id = $1 AND ex.other_user_id = u.id
            WHERE ${VISIBLE} AND u.id <> ALL($2::uuid[]) AND u.username <> ALL($3::text[])
              AND ${NOT_PENDING}
              AND NOT EXISTS (SELECT 1 FROM recommendation_dismissals x WHERE x.user_id = $1 AND x.other_user_id = u.id AND x.created_at > now() - interval '90 days')
              AND NOT EXISTS (SELECT 1 FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND (
                    (g.kind IN ('hide','not_interested') AND g.created_at > now() - interval '90 days') OR (g.kind = 'know_them' AND g.created_at > now() - interval '365 days') OR (g.kind = 'not_relevant' AND g.created_at > now() - interval '30 days')))
            ORDER BY COALESCE(ex.shown_count, 0), ex.last_shown_at NULLS FIRST,
                     ((u.headline IS NOT NULL AND u.headline <> '')::int + (u.avatar_url IS NOT NULL)::int + (pd.show_skills AND cardinality(pd.skills) > 0)::int + (pd.show_interests AND cardinality(pd.interests) > 0)::int) DESC,
                     md5(u.id::text || $1::text), u.id
            LIMIT $4`, [viewerId, (scored as Array<{ id: string }>).map((x) => x.id), skip, lim]);
        discoverable = got.rows.map((r) => ({ tier: 'discoverable' as const, displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), username: asStr(r.username), headline: null, reasons: [{ kind: 'discoverable' as const, text: 'On Olora', selfDeclared: false }], id: asStr(r.id) }));
      }
      const shownIds = [...picked.map((x) => x.id), ...(discoverable as Array<Suggestion & { id: string }>).map((x) => x.id)];
      if (!searched && shownIds.length) await this.pool.query(`INSERT INTO recommendation_exposure (user_id, other_user_id) SELECT $1, x FROM unnest($2::uuid[]) x ON CONFLICT (user_id, other_user_id) DO UPDATE SET shown_count = recommendation_exposure.shown_count + 1, last_shown_at = now()`, [viewerId, shownIds]).catch(() => undefined);
      if (!searched && shownIds.length) await metric(this.pool, 'discovery_shown', shownIds.length).catch(() => undefined);
      if (!searched && !shownIds.length) await metric(this.pool, 'discovery_empty').catch(() => undefined);
      discoverable = discoverable.map((x) => { const { id: _id, ...rest } = x as Suggestion & { id?: string }; return rest; });
      return ok({ people: picked.map((x) => x.s), discoverable, searched, terms });
    });
  }

  /** The private journal: what actually happened in the caller's own network, read from the rows that recorded it (no second event table, so nothing can drift or be invented).
   *  Only the caller's own side of each event is shown. Newest first; `before` is the `at` of the last event seen. */
  async journal(userId: string, before?: string): Promise<Out<{ events: JournalEvent[]; next: string | null }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    if (before !== undefined && Number.isNaN(Date.parse(before))) return fail('INVALID_INPUT');
    return this.guard('opp.journal', async () => {
      const { rows } = await this.pool.query(
        `WITH ev AS (
           SELECT 'connection_confirmed' AS kind, r.confirmed_at AS at, o.display_name AS name FROM wcim_trusted_relationships r
             JOIN users o ON o.id = CASE WHEN r.source_user_id = $1 THEN r.target_user_id ELSE r.source_user_id END
            WHERE (r.source_user_id = $1 OR r.target_user_id = $1) AND r.confirmed_at IS NOT NULL
           UNION ALL SELECT 'introduction_requested', i.created_at, t.display_name FROM introduction_requests i JOIN users t ON t.id = i.target_id WHERE i.requester_id = $1
           UNION ALL SELECT 'introduction_completed', i.decided_at, t.display_name FROM introduction_requests i JOIN users t ON t.id = i.target_id WHERE i.requester_id = $1 AND i.status = 'accepted' AND i.decided_at IS NOT NULL
           UNION ALL SELECT 'community_joined', m.joined_at, k.name FROM community_members m JOIN communities k ON k.id = m.community_id WHERE m.user_id = $1 AND m.status = 'active' AND m.joined_at IS NOT NULL)
         SELECT kind, at, name, (kind = 'connection_confirmed' AND at = min(at) FILTER (WHERE kind = 'connection_confirmed') OVER ()) AS first
           FROM ev WHERE ($2::timestamptz IS NULL OR at < $2::timestamptz) ORDER BY at DESC LIMIT 31`, [userId, before ?? null]);
      const page = rows.slice(0, 30);
      return ok({ events: page.map((r) => ({ kind: (r.first === true ? 'first_connection' : r.kind) as JournalEvent['kind'], at: iso(new Date(String(r.at)))!, name: optStr(r.name) })), next: rows.length > 30 ? iso(new Date(String(page[29]!.at)))! : null });
    });
  }

  /** "Not for me": this person is left out of the viewer's suggestions for 90 days. Private; the other person is never told. */
  /** Block a person shown to the viewer in suggestions. Only someone the viewer may currently see can be blocked this way (no probing of usernames); it also drops them from suggestions at once. */
  async blockPerson(userId: string, username: string): Promise<Out<{ blocked: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.block', async () => {
      const { rows } = await this.pool.query(`SELECT u.id FROM users u WHERE u.username = lower($2) AND ${eligibleTarget('u', '$1')}`, [userId, username]);
      if (!rows[0]) return fail('NOT_FOUND');
      const other = asStr(rows[0].id);
      const n = await this.pool.query(`SELECT count(*)::int AS n FROM blocks WHERE blocker_user_id = $1`, [userId]);
      if (Number(n.rows[0]!.n) >= 500) return fail('QUOTA_EXCEEDED');
      await this.pool.query(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2) ON CONFLICT (blocker_user_id, blocked_user_id) DO NOTHING`, [userId, other]);
      return ok({ blocked: true as const });
    });
  }
  async dismiss(userId: string, username: string): Promise<Out<{ dismissed: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.dismiss', async () => {
      const { rows } = await this.pool.query(`SELECT id FROM users WHERE username = lower($1) AND id <> $2`, [username, userId]);
      if (!rows[0]) return fail('NOT_FOUND');
      await this.pool.query(`INSERT INTO recommendation_dismissals (user_id, other_user_id) VALUES ($1, $2) ON CONFLICT (user_id, other_user_id) DO UPDATE SET created_at = now()`, [userId, rows[0].id]);
      await metric(this.pool, 'recommendation_dismissed').catch(() => undefined);
      return ok({ dismissed: true as const });
    });
  }

  /** Private feedback on a suggestion. The other person is never told, and nothing here is permanent: hide and not-interested last 90 days, "I know them" a year, "not relevant" 30 days,
   *  "relevant" lifts for 180 days. "fewer" lowers one kind of reason (never removes it). Setting a new kind replaces the old one for that person. */
  async feedback(userId: string, username: string, kind: 'relevant' | 'not_relevant' | 'know_them' | 'not_interested' | 'hide' | 'fewer', reasonKind?: string): Promise<Out<{ saved: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.feedback', async () => {
      if (kind === 'fewer') {
        await this.pool.query(`INSERT INTO recommendation_preferences (user_id, fewer) VALUES ($1, ARRAY[$2]::text[])
          ON CONFLICT (user_id) DO UPDATE SET fewer = (SELECT array_agg(DISTINCT k) FROM unnest(recommendation_preferences.fewer || EXCLUDED.fewer) k), updated_at = now()`, [userId, reasonKind]);
      } else {
        const { rows } = await this.pool.query(`SELECT id FROM users WHERE username = lower($1) AND id <> $2 AND account_status = 'active'`, [username, userId]);
        if (!rows[0]) return fail('NOT_FOUND');
        await this.pool.query(`INSERT INTO recommendation_feedback (user_id, other_user_id, kind) VALUES ($1, $2, $3) ON CONFLICT (user_id, other_user_id) DO UPDATE SET kind = EXCLUDED.kind, created_at = now()`, [userId, rows[0].id, kind]);
      }
      await metric(this.pool, `recommendation_feedback_${kind}`).catch(() => undefined); // an aggregate daily count only
      return ok({ saved: true as const });
    });
  }
  /** Start over: forget every piece of feedback, dismissal and "fewer" preference this person has given. */
  async resetFeedback(userId: string): Promise<Out<{ reset: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ reset: true }>('opp.feedback.reset', async (c) => { // one transaction: a failure never leaves a half-reset history
      await c.query('DELETE FROM recommendation_feedback WHERE user_id = $1', [userId]);
      await c.query('DELETE FROM recommendation_dismissals WHERE user_id = $1', [userId]);
      await c.query('DELETE FROM recommendation_preferences WHERE user_id = $1', [userId]);
      return ok({ reset: true as const });
    });
  }

  /** The last seven days, from real rows only. Counts the caller's own activity; it never reveals anyone else's connections. */
  async week(userId: string): Promise<Out<Week>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.week', async () => {
      const n = (sql: string) => this.pool.query(sql, [userId]).then((r) => Number(r.rows[0]?.n ?? 0));
      const [newConnections, introductionsCompleted, introductionsWaiting, invitationsAccepted, communitiesJoined, now] = await Promise.all([
        n(`SELECT count(*)::int AS n FROM wcim_trusted_relationships WHERE (source_user_id = $1 OR target_user_id = $1) AND confirmed_at > now() - interval '7 days'`),
        n(`SELECT count(*)::int AS n FROM introduction_requests WHERE status = 'accepted' AND decided_at > now() - interval '7 days' AND (requester_id = $1 OR connector_id = $1 OR target_id = $1)`),
        n(`SELECT count(*)::int AS n FROM introduction_requests r WHERE ${NOT_CUT('$1')} AND expires_at > now() AND ((connector_id = $1 AND status = 'pending_connector') OR (target_id = $1 AND status = 'pending_target'))`),
        n(`SELECT count(*)::int AS n FROM invite_redemptions v JOIN invite_links l ON l.id = v.invite_id WHERE l.owner_id = $1 AND v.outcome = 'accepted' AND v.created_at > now() - interval '7 days'`),
        n(`SELECT count(*)::int AS n FROM community_members WHERE user_id = $1 AND status = 'active' AND joined_at > now() - interval '7 days'`),
        this.pool.query('SELECT now() AS t'),
      ]);
      return ok({ newConnections, introductionsCompleted, introductionsWaiting, invitationsAccepted, communitiesJoined, since: iso(new Date(new Date(String(now.rows[0]!.t)).getTime() - 7 * 86_400_000))! });
    });
  }

  /** Counts from the person's own confirmed relationships only. Nothing about anyone else is revealed: a community count includes only connections who chose to show that membership. */
  async network(userId: string): Promise<Out<NetworkInsights>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.network', async () => {
      const mine = `SELECT r.id, r.relationship_type, r.confirmed_at, CASE WHEN r.source_user_id = $1 THEN r.target_user_id ELSE r.source_user_id END AS other FROM relationships r
        WHERE (r.source_user_id = $1 OR r.target_user_id = $1) AND r.verification_status = 'confirmed' AND r.confirmed_at IS NOT NULL AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > now())
          AND NOT wcim_users_blocked(r.source_user_id, r.target_user_id) AND NOT wcim_suspended(r.source_user_id) AND NOT wcim_suspended(r.target_user_id)`;
      const [tot, types, months, ready, comms] = await Promise.all([
        this.pool.query(`WITH m AS (${mine}) SELECT count(*)::int AS total, count(*) FILTER (WHERE confirmed_at > now() - interval '30 days')::int AS l30, count(*) FILTER (WHERE confirmed_at > now() - interval '90 days')::int AS l90 FROM m`, [userId]),
        this.pool.query(`WITH m AS (${mine}) SELECT relationship_type AS k, count(*)::int AS n FROM m GROUP BY 1 ORDER BY n DESC, k`, [userId]),
        this.pool.query(`WITH m AS (${mine}) SELECT to_char(date_trunc('month', confirmed_at), 'YYYY-MM') AS k, count(*)::int AS n FROM m WHERE confirmed_at > date_trunc('month', now()) - interval '5 months' GROUP BY 1 ORDER BY 1`, [userId]),
        this.pool.query(`SELECT count(*)::int AS n FROM wcim_trusted_relationships WHERE source_user_id = $1 OR target_user_id = $1`, [userId]),
        this.pool.query(`WITH m AS (${mine}) SELECT c.name, count(DISTINCT m.other)::int AS n FROM community_members mine JOIN communities c ON c.id = mine.community_id AND c.status = 'approved'
          JOIN community_members o ON o.community_id = c.id AND o.status = 'active' AND o.show_membership JOIN m ON m.other = o.user_id
          WHERE mine.user_id = $1 AND mine.status = 'active' GROUP BY c.id, c.name ORDER BY n DESC, c.name LIMIT 8`, [userId]),
      ]);
      const t = tot.rows[0]!;
      return ok({ total: Number(t.total), last30: Number(t.l30), last90: Number(t.l90), introReady: Number(ready.rows[0]!.n),
        byType: types.rows.map((r) => ({ type: String(r.k), count: Number(r.n) })), byMonth: months.rows.map((r) => ({ month: String(r.k), count: Number(r.n) })),
        communities: comms.rows.map((r) => ({ name: String(r.name), connections: Number(r.n) })) });
    });
  }

  /** Bounded exploration of the person's own network. Without `via`: people one step beyond the member's connections, ranked by shared connections.
   *  With `via` (a connection, or a person already shown at step two): that person's own eligible connections, one step further.
   *  One set-based query per call; every middle person must be allowed to carry introductions; every target passes the discovery eligibility rule. */
  async explore(userId: string, o: { via?: string; limit?: number; cursor?: string; offset?: number }): Promise<Out<ExploreResult>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const limit = Math.min(Math.max(Math.trunc(o.limit ?? 20), 1), 50);
    // A cursor is only a position in the ordering. It carries no authority: the viewer, the via person and every eligibility rule are checked again on every request,
    // and it is bound to the list it came from, so one from another list is refused.
    const viaKey = (o.via ?? '').toLowerCase();
    let cur: { m: number; n: string; u: string } | null = null;
    if (o.cursor !== undefined && o.cursor !== '') {
      try {
        const c = JSON.parse(Buffer.from(String(o.cursor).slice(0, 400), 'base64url').toString('utf8')) as { v?: string; m?: number; n?: string; u?: string };
        if (c.v !== viaKey || typeof c.n !== 'string' || typeof c.u !== 'string' || !Number.isInteger(c.m ?? 0)) return fail('INVALID_INPUT');
        cur = { m: c.m ?? 1, n: c.n.slice(0, 200), u: c.u.slice(0, 60) };
      } catch { return fail('INVALID_INPUT'); }
    }
    // Old clients that still send a numeric offset (and no cursor) keep working, with the old ceiling.
    const legacyOffset = cur ? 0 : Math.min(Math.max(Math.trunc(o.offset ?? 0), 0), 500);
    const NB = (a: string) => `SELECT CASE WHEN t.source_user_id = ${a} THEN t.target_user_id ELSE t.source_user_id END FROM wcim_trusted_relationships t WHERE t.source_user_id = ${a} OR t.target_user_id = ${a}`;
    const NOT_MINE = `NOT EXISTS (SELECT 1 FROM wcim_trusted_relationships d WHERE (d.source_user_id = $1 AND d.target_user_id = u.id) OR (d.target_user_id = $1 AND d.source_user_id = u.id))`;
    // Position in the ordering (shared shared-connections descending, then name, then username). All three are compared in the database, so a page is one bounded keyset scan.
    const AFTER = (p: number) => `($${p}::int IS NULL OR p.mutuals < $${p} OR (p.mutuals = $${p} AND (p.display_name, p.username) > ($${p + 1}::text, $${p + 2}::text)))`;
    return this.guard('opp.explore', async () => {
      const cols = `u.username, u.display_name, u.avatar_url, u.headline`;
      let via: ExploreResult['via'] = null; let rows: Array<Record<string, unknown>>; let degree: 2 | 3 = 2;
      const pos = [cur ? cur.m : null, cur ? cur.n : null, cur ? cur.u : null];
      if (!viaKey) {
        ({ rows } = await this.pool.query(
          `WITH mids AS (SELECT m.id, m.display_name FROM users m WHERE m.id IN (${NB('$1')}) AND ${canConnectThrough('m')}),
           c AS (SELECT u.id, ${cols}, count(DISTINCT mids.id)::int AS mutuals, (array_agg(DISTINCT mids.display_name))[1:3] AS through
                   FROM mids JOIN wcim_trusted_relationships b ON b.source_user_id = mids.id OR b.target_user_id = mids.id
                   JOIN users u ON u.id = CASE WHEN b.source_user_id = mids.id THEN b.target_user_id ELSE b.source_user_id END
                  WHERE ${eligibleTarget('u', '$1')} AND ${NOT_MINE} GROUP BY u.id),
           p AS (SELECT *, count(*) OVER ()::int AS total FROM c)
           SELECT * FROM p WHERE ${AFTER(2)} ORDER BY p.mutuals DESC, p.display_name, p.username LIMIT $5 OFFSET $6`, [userId, ...pos, limit + 1, legacyOffset]));
      } else {
        const v = await this.pool.query(
          `SELECT u.id, u.username, u.display_name, (u.id IN (${NB('$1')})) AS first_degree,
                  EXISTS (SELECT 1 FROM users m WHERE m.id IN (${NB('$1')}) AND ${canConnectThrough('m')} AND u.id IN (${NB('m.id')})) AS second_degree,
                  ${canConnectThrough('u')} AS can_carry
             FROM users u WHERE lower(u.username) = lower($2) AND ${eligibleTarget('u', '$1')}`, [userId, String(o.via).slice(0, 40)]);
        const vr = v.rows[0];
        if (!vr || (!vr.first_degree && !vr.second_degree)) return fail('NOT_FOUND'); // unknown, hidden, blocked and too far look the same
        const first = Boolean(vr.first_degree);
        via = { username: String(vr.username), displayName: String(vr.display_name), degree: first ? 1 : 2 }; degree = first ? 2 : 3;
        if (!vr.can_carry) return ok({ via, people: [], total: 0, hasMore: false, nextCursor: null });
        ({ rows } = await this.pool.query(
          `WITH c AS (SELECT u.id, ${cols}, 1 AS mutuals, ARRAY[$4::text] AS through FROM users u WHERE u.id IN (${NB('$5::uuid')}) AND ${eligibleTarget('u', '$1')} AND ${NOT_MINE} AND u.id <> $5::uuid),
           p AS (SELECT *, count(*) OVER ()::int AS total FROM c)
           SELECT * FROM p WHERE (${AFTER(6)}) ORDER BY p.display_name, p.username LIMIT $2 OFFSET $3`, [userId, limit + 1, legacyOffset, via.displayName, vr.id, ...pos]));
      }
      const more = rows.length > limit; const page = more ? rows.slice(0, limit) : rows; const last = page[page.length - 1];
      const total = rows[0] ? Number(rows[0].total) : 0;
      const nextCursor = more && last ? Buffer.from(JSON.stringify({ v: viaKey, m: Number(last.mutuals), n: String(last.display_name), u: String(last.username) })).toString('base64url') : null;
      return ok({ via, total, hasMore: more, nextCursor, people: page.map((r) => ({ username: String(r.username), displayName: String(r.display_name), avatarUrl: optStr(r.avatar_url) ?? null, headline: optStr(r.headline) ?? null, degree, mutuals: Number(r.mutuals), through: (r.through as string[] | null) ?? [] })) });
    });
  }
}
