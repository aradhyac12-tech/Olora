// Slice 5.5: self-declared discovery information, "people worth knowing" with a reason for every suggestion, need-based search, and an on-demand weekly summary.
// Everything here is deterministic (keyword and relationship rules). There is no AI or semantic matching, and nothing is invented: no reason, no person, no number.
import { BaseService, iso, metric, optStr, validIds } from '../trust/common.ts';
import { asStr, fail, ok, type Out } from '../social/db.ts';

export const NEEDS = { career: ['career', 'job', 'hiring', 'recruit'], education: ['education', 'study', 'university', 'teacher', 'research'], business: ['business', 'startup', 'founder', 'sales'],
  projects: ['project', 'build', 'product'], expertise: ['expert', 'specialist', 'consult'], mentorship: ['mentor', 'coach', 'guide'], collaboration: ['collaborat', 'partner', 'together'],
  skills: [], networking: [] } as const;
export type Need = keyof typeof NEEDS;
const STOP = new Set(['someone', 'person', 'people', 'looking', 'experienced', 'with', 'who', 'the', 'and', 'for', 'about', 'want', 'meet', 'find', 'need', 'help', 'that', 'has', 'have', 'from', 'into', 'work', 'working']);
/** Words worth matching: three or more letters, no filler. Used for the plain-language description of the person someone hopes to meet. */
export const tokens = (text: string): string[] => [...new Set(text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}+#.]+/u).map((w) => w.replace(/^[.+#]+|[.+#]+$/g, '')).filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 8);
const clean = (xs: string[]): string[] => [...new Set(xs.map((x) => x.normalize('NFKC').replace(/\s+/g, ' ').trim()).filter((x) => x.length >= 1 && x.length <= 40))].slice(0, 10);

export interface Discovery { skills: string[]; interests: string[]; canHelp: string | null; wantsToMeet: string | null; industry: string | null; education: string | null; experience: string | null; showBackground: boolean; showSkills: boolean; showInterests: boolean; showCanHelp: boolean; showWants: boolean }
export interface Reason { kind: 'path' | 'community' | 'interest' | 'skill' | 'help' | 'headline' | 'background'; text: string; selfDeclared: boolean }
export interface Suggestion { displayName: string; avatarUrl: string | null; username: string; headline: string | null; reasons: Reason[] }
export interface JournalEvent { kind: 'first_connection' | 'connection_confirmed' | 'introduction_requested' | 'introduction_completed' | 'community_joined'; at: string; name: string | null }
export interface Week { newConnections: number; introductionsCompleted: number; introductionsWaiting: number; invitationsAccepted: number; communitiesJoined: number; since: string }

const VISIBLE = `u.id <> $1 AND u.account_status = 'active' AND u.discoverable AND u.findable_by_name AND u.username IS NOT NULL AND NOT wcim_users_blocked(u.id, $1)
  AND NOT wcim_has_restriction(u.id, ARRAY['suspend_temporary','suspend_permanent','restrict_profile'])
  AND NOT EXISTS (SELECT 1 FROM wcim_trusted_relationships d WHERE (d.source_user_id = $1 AND d.target_user_id = u.id) OR (d.target_user_id = $1 AND d.source_user_id = u.id))`;
export const VIA_PATH = `EXISTS (SELECT 1 FROM wcim_trusted_relationships a
    JOIN users m ON m.id = CASE WHEN a.source_user_id = $1 THEN a.target_user_id ELSE a.source_user_id END
    JOIN wcim_trusted_relationships b ON (b.source_user_id = m.id AND b.target_user_id = u.id) OR (b.target_user_id = m.id AND b.source_user_id = u.id)
   WHERE (a.source_user_id = $1 OR a.target_user_id = $1) AND m.id <> u.id AND m.account_status = 'active' AND m.accepts_introductions
     AND NOT wcim_users_blocked(m.id, u.id) AND NOT wcim_users_blocked(m.id, $1))`;
export const SHARED_COMMUNITY = `(SELECT k.name FROM community_members mv JOIN community_members mt ON mt.community_id = mv.community_id AND mt.user_id = u.id AND mt.status = 'active' AND mt.show_membership
    JOIN communities k ON k.id = mv.community_id AND k.status = 'approved' WHERE mv.user_id = $1 AND mv.status = 'active' ORDER BY lower(k.name) LIMIT 1)`;

export class OpportunityService extends BaseService {
  async mine(userId: string): Promise<Out<Discovery>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('opp.mine', async () => {
      const { rows } = await this.pool.query('SELECT * FROM profile_discovery WHERE user_id = $1', [userId]); const r = rows[0];
      return ok({ skills: (r?.skills as string[]) ?? [], interests: (r?.interests as string[]) ?? [], canHelp: optStr(r?.can_help), wantsToMeet: optStr(r?.wants_to_meet), industry: optStr(r?.industry), education: optStr(r?.education), experience: optStr(r?.experience), showBackground: r?.show_background === true,
        showSkills: r?.show_skills === true, showInterests: r?.show_interests === true, showCanHelp: r?.show_can_help === true, showWants: r?.show_wants === true });
    });
  }

  async save(userId: string, p: Partial<Discovery>): Promise<Out<Discovery>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const text = (v: string | null | undefined) => (v === undefined ? undefined : v === null || v.trim() === '' ? null : v.normalize('NFKC').trim().slice(0, 300));
    return this.tx<Discovery>('opp.save', async (c) => {
      const cur = (await this.mine(userId)); if (!cur.ok) return cur;
      const n = { ...cur.value, ...(p.skills ? { skills: clean(p.skills) } : {}), ...(p.interests ? { interests: clean(p.interests) } : {}),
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
  async people(viewerId: string, o: { need?: Need; q?: string }): Promise<Out<{ people: Suggestion[]; searched: boolean; terms: string[] }>> {
    if (!validIds(viewerId)) return fail('NOT_FOUND');
    const terms = [...new Set([...(o.q ? tokens(o.q) : []), ...(o.need ? NEEDS[o.need] : [])])].slice(0, 12), searched = terms.length > 0;
    return this.guard('opp.people', async () => {
      const me = await this.pool.query('SELECT interests, wants_to_meet FROM profile_discovery WHERE user_id = $1', [viewerId]);
      const myInterests = ((me.rows[0]?.interests as string[]) ?? []).map((x) => x.toLowerCase());
      const wants = tokens(optStr(me.rows[0]?.wants_to_meet) ?? '').slice(0, 8);
      const fewer = new Set(((await this.pool.query('SELECT fewer FROM recommendation_preferences WHERE user_id = $1', [viewerId])).rows[0]?.fewer as string[] | undefined) ?? []);
      // Candidates are chosen by relevance IN THE DATABASE (a signal is required), not by sign-up date: the first 300 newest accounts are not the 300 best.
      // Ties go to whoever has been shown least recently, so suggestions rotate. In browse mode people the viewer dismissed in the last 90 days are left out.
      const HAY = `lower(concat_ws(' ', u.headline, CASE WHEN pd.show_skills THEN array_to_string(pd.skills, ' ') END, CASE WHEN pd.show_interests THEN array_to_string(pd.interests, ' ') END,
        CASE WHEN pd.show_can_help THEN pd.can_help END, CASE WHEN pd.show_background THEN concat_ws(' ', pd.industry, pd.education, pd.experience) END))`;
      const OFFER = `lower(concat_ws(' ', CASE WHEN pd.show_skills THEN array_to_string(pd.skills, ' ') END, CASE WHEN pd.show_can_help THEN pd.can_help END))`;
      const { rows } = await this.pool.query(
        `WITH c AS (
           SELECT u.id, u.display_name, u.avatar_url, u.username, u.headline, ${VIA_PATH} AS via_path, ${SHARED_COMMUNITY} AS shared_community,
                  CASE WHEN pd.show_skills THEN pd.skills ELSE '{}' END AS skills, CASE WHEN pd.show_interests THEN pd.interests ELSE '{}' END AS interests,
                  CASE WHEN pd.show_can_help THEN pd.can_help END AS can_help, CASE WHEN pd.show_wants THEN pd.wants_to_meet END AS wants,
                  CASE WHEN pd.show_background THEN concat_ws(' ', pd.industry, pd.education, pd.experience) END AS background,
                  (pd.show_interests AND EXISTS (SELECT 1 FROM unnest(pd.interests) i WHERE lower(i) = ANY($2::text[]))) AS shared_interest,
                  EXISTS (SELECT 1 FROM unnest($3::text[]) w WHERE ${HAY} LIKE '%' || w || '%') AS term_hit,
                  EXISTS (SELECT 1 FROM unnest($4::text[]) w WHERE ${OFFER} LIKE '%' || w || '%') AS offer_hit,
                  ex.last_shown_at, (SELECT g.kind FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND g.kind = 'relevant' AND g.created_at > now() - interval '180 days') AS liked
             FROM users u LEFT JOIN profile_discovery pd ON pd.user_id = u.id LEFT JOIN recommendation_exposure ex ON ex.user_id = $1 AND ex.other_user_id = u.id
            WHERE ${VISIBLE}
              AND ($5::boolean OR NOT EXISTS (SELECT 1 FROM recommendation_dismissals x WHERE x.user_id = $1 AND x.other_user_id = u.id AND x.created_at > now() - interval '90 days'))
              AND ($5::boolean OR NOT EXISTS (SELECT 1 FROM recommendation_feedback g WHERE g.user_id = $1 AND g.other_user_id = u.id AND (
                    (g.kind IN ('hide','not_interested') AND g.created_at > now() - interval '90 days') OR (g.kind = 'know_them' AND g.created_at > now() - interval '365 days') OR (g.kind = 'not_relevant' AND g.created_at > now() - interval '30 days')))))
         SELECT * FROM c WHERE CASE WHEN $5::boolean THEN term_hit ELSE (via_path OR shared_community IS NOT NULL OR shared_interest OR offer_hit) END
          ORDER BY (via_path::int * 3 + (shared_community IS NOT NULL)::int * 2 + shared_interest::int + term_hit::int * 3 + offer_hit::int * 2) DESC, last_shown_at ASC NULLS FIRST, id LIMIT 300`,
        [viewerId, myInterests, terms, wants, searched]);
      const scored: Array<{ s: Suggestion; score: number; id: string }> = [];
      for (const r of rows) {
        const reasons: Reason[] = []; let score = 0;
        const skills = (r.skills as string[]), interests = (r.interests as string[]), help = optStr(r.can_help), headline = optStr(r.headline);
        const hay = (t: string) => terms.filter((w) => t.toLowerCase().includes(w));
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
          if (shared.length) { reasons.push({ kind: 'interest', text: `Shares your stated interest: ${shared.slice(0, 2).join(', ')}`, selfDeclared: true }); score += 1; }
        }
        if (!searched && r.offer_hit === true) { const w = wants.filter((x) => [...skills, help ?? ''].join(' ').toLowerCase().includes(x)); if (w.length) { reasons.push({ kind: 'skill', text: `Offers something that matches what you want to meet: ${w.slice(0, 2).join(', ')}`, selfDeclared: true }); score += 2; } }
        if (r.via_path === true) { reasons.push({ kind: 'path', text: 'Connected to you through two confirmed relationships', selfDeclared: false }); score += 3; }
        if (r.shared_community) { reasons.push({ kind: 'community', text: `Member of a community you both belong to: ${asStr(r.shared_community)}`, selfDeclared: false }); score += 2; }
        if (!reasons.length) continue;
        if (r.liked === 'relevant') score += 2; // they said this kind of match was useful: a small, temporary lift. It never adds a reason that is not true.
        for (const k of new Set(reasons.map((x) => x.kind))) if (fewer.has(k)) score -= 2; // "show fewer like this": lowered, never removed, so a strong match can still appear
        scored.push({ score, id: asStr(r.id), s: { displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), username: asStr(r.username), headline, reasons } });
      }
      scored.sort((a, b) => b.score - a.score || a.s.displayName.localeCompare(b.s.displayName));
      if (searched) await metric(this.pool, 'discovery_search_performed').catch(() => undefined); // an aggregate daily count only: no query text, no person
      // Diversity: no single kind of reason (and no single community) fills the list; the rest of the strong matches follow when there is room.
      const picked: Array<{ s: Suggestion; score: number; id: string }> = [], rest: typeof picked = [], seen = new Map<string, number>();
      for (const x of scored as Array<{ s: Suggestion; score: number; id: string }>) { const key = searched ? 'q' : x.s.reasons[0]!.kind + (x.s.reasons[0]!.kind === 'community' ? x.s.reasons[0]!.text : ''); const n = seen.get(key) ?? 0;
        if (n < (fewer.has(x.s.reasons[0]!.kind) ? 1 : 4) && picked.length < 12) { picked.push(x); seen.set(key, n + 1); } else rest.push(x); }
      for (const x of rest) if (picked.length < 12) picked.push(x);
      if (!searched && picked.length) await this.pool.query(`INSERT INTO recommendation_exposure (user_id, other_user_id) SELECT $1, x FROM unnest($2::uuid[]) x ON CONFLICT (user_id, other_user_id) DO UPDATE SET shown_count = recommendation_exposure.shown_count + 1, last_shown_at = now()`, [viewerId, picked.map((x) => x.id)]).catch(() => undefined);
      return ok({ people: picked.map((x) => x.s), searched, terms });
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
    return this.guard('opp.feedback.reset', async () => {
      await this.pool.query('DELETE FROM recommendation_feedback WHERE user_id = $1', [userId]);
      await this.pool.query('DELETE FROM recommendation_dismissals WHERE user_id = $1', [userId]);
      await this.pool.query('DELETE FROM recommendation_preferences WHERE user_id = $1', [userId]);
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
        n(`SELECT count(*)::int AS n FROM introduction_requests WHERE expires_at > now() AND ((connector_id = $1 AND status = 'pending_connector') OR (target_id = $1 AND status = 'pending_target'))`),
        n(`SELECT count(*)::int AS n FROM invite_redemptions v JOIN invite_links l ON l.id = v.invite_id WHERE l.owner_id = $1 AND v.outcome = 'accepted' AND v.created_at > now() - interval '7 days'`),
        n(`SELECT count(*)::int AS n FROM community_members WHERE user_id = $1 AND status = 'active' AND joined_at > now() - interval '7 days'`),
        this.pool.query('SELECT now() AS t'),
      ]);
      return ok({ newConnections, introductionsCompleted, introductionsWaiting, invitationsAccepted, communitiesJoined, since: iso(new Date(new Date(String(now.rows[0]!.t)).getTime() - 7 * 86_400_000))! });
    });
  }
}
