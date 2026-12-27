// "Is this the person you are trying to reach?" Everything shown about someone is evidence they consented to show, labelled for what it is.
// Never: email, phone, ids, hidden connections, or any connection of theirs that the viewer does not already share.
import { publicChecks } from '../trust/checks/service.ts';
import type { PgQueryable } from '../graph/pgStore.ts';
import { eligibleTarget, canConnectThrough } from './eligibility.ts';
import type { Logger } from '../introductions/logger.ts';
import type { SearchPort } from '../server/app.ts';
import { findByUsername } from '../social/username.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, iso, metric, optStr, sha256, validIds } from '../trust/common.ts';
import { nameMatch, rankResults, type Signals } from './ranking.ts';

export const ESTABLISHED_DAYS = 30, NAME_QUERY_MIN = 3, MAX_RESULTS = 10;
export type Evidence =
  | { kind: 'contact'; label: string }
  | { kind: 'live' | 'photo' | 'age'; label: string; detail: string }
  | { kind: 'identity'; label: string; detail: string; at: string }
  | { kind: 'affiliation'; label: string; detail: string; at: string }
  | { kind: 'community_signal'; label: string; detail: string }
  | { kind: 'community'; label: string }
  | { kind: 'mutual'; label: string }
  | { kind: 'account_age' | 'username'; label: string };
export interface ProfileCard {
  displayName: string; avatarUrl: string | null; username: string; headline: string | null; location: string | null; distinguishingNote: string | null;
  /** Universities this person chose to show, as "Name, Country". Their own words; never verified. */ universities: string[];
  evidence: Evidence[]; similarNames: number; existing: 'none' | 'confirmed' | 'pending'; route: 'direct' | 'available' | 'none';
  /** True until the two people are connected: only name, picture, username and the badges the owner chose to show are visible. */ locked: boolean;
}
export interface DirectoryEntry { displayName: string; avatarUrl: string | null; username: string; headline: string | null; existing: 'none' | 'confirmed' | 'pending'; locked: boolean }
export interface SearchResult { displayName: string; avatarUrl: string | null; username: string; headline: string | null; location: string | null; distinguishingNote: string | null; affiliations: string[]; reasons: string[];
  /** Only what this person chose to show; false also means "not shared". */ emailConfirmed: boolean; photoConfirmed: boolean; ageChecked: boolean; locked: boolean; identityChecked: boolean;
  /** People you both know whom this person agreed to show (at most 5), and whether an introduction can be asked for. */ mutuals: number; route: ProfileCard['route'] }

const VISIBLE_AFFILIATIONS = `
  SELECT p.user_id, i.id AS institution_id, i.name, i.country_name, i.country, p.programme FROM profile_universities p JOIN institutions i ON i.id = p.institution_id AND i.status = 'approved'
   WHERE p.user_id = ANY($1::uuid[]) AND p.visible ORDER BY lower(i.name)`;
/** Mutual connections the target agreed to show, naming only people who accept introductions and whom the viewer already knows. */
const MUTUALS = `
  SELECT m.display_name FROM wcim_trusted_relationships a
    JOIN users m ON m.id = CASE WHEN a.source_user_id = $1 THEN a.target_user_id ELSE a.source_user_id END
    JOIN wcim_trusted_relationships b ON (b.source_user_id = m.id AND b.target_user_id = $2) OR (b.target_user_id = m.id AND b.source_user_id = $2)
   WHERE (a.source_user_id = $1 OR a.target_user_id = $1) AND m.id <> $2 AND ${canConnectThrough('m')} AND NOT wcim_users_blocked(m.id, $2) AND NOT wcim_users_blocked(m.id, $1)
     AND EXISTS (SELECT 1 FROM users t WHERE t.id = $2 AND t.show_mutual_connections)
   ORDER BY lower(m.display_name) LIMIT 5`;

/** Batched form of MUTUALS: one query for all candidates. Same rules; at most 5 names per target are kept by the caller. */
const MUTUALS_BATCH = `
  SELECT t.id::text AS target_id, m.display_name FROM unnest($2::uuid[]) AS t(id)
    JOIN users tu ON tu.id = t.id AND tu.show_mutual_connections
    JOIN wcim_trusted_relationships a ON (a.source_user_id = $1 OR a.target_user_id = $1)
    JOIN users m ON m.id = CASE WHEN a.source_user_id = $1 THEN a.target_user_id ELSE a.source_user_id END
    JOIN wcim_trusted_relationships b ON (b.source_user_id = m.id AND b.target_user_id = t.id) OR (b.target_user_id = m.id AND b.source_user_id = t.id)
   WHERE m.id <> t.id AND ${canConnectThrough('m')} AND NOT wcim_users_blocked(m.id, t.id) AND NOT wcim_users_blocked(m.id, $1)
   ORDER BY t.id, lower(m.display_name)`;

/** Which of these people the viewer is confirmed-connected to. Everything else about a profile stays locked until then. */
async function connectedAmong(pool: SocialPool, viewerId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { rows } = await pool.query(
    `SELECT CASE WHEN source_user_id = $1 THEN target_user_id ELSE source_user_id END::text AS other FROM relationships
      WHERE revoked_at IS NULL AND direction = 'mutual' AND verification_status = 'confirmed' AND (expires_at IS NULL OR expires_at > now())
        AND ((source_user_id = $1 AND target_user_id = ANY($2::uuid[])) OR (target_user_id = $1 AND source_user_id = ANY($2::uuid[])))`, [viewerId, ids]);
  return new Set(rows.map((r) => asStr(r.other)));
}

const DIRECTORY_PAGE = 30;

export class DiscoveryService extends BaseService {
  private readonly routes: SearchPort;
  private readonly requireContact: boolean;
  constructor(pool: SocialPool, routes: SearchPort, o: { logger?: Logger; requireVerifiedContact?: boolean } = {}) { super(pool, o.logger); this.routes = routes; this.requireContact = o.requireVerifiedContact ?? false; }

  private async route(viewerId: string, targetId: string): Promise<ProfileCard['route']> {
    const r = await this.routes.search(viewerId, targetId);
    if (!r.ok || r.value.status !== 'found') return 'none';
    return r.value.routes.some((p) => p.hops === 1) ? 'direct' : r.value.routes.some((p) => p.canRequest) ? 'available' : 'none';
  }

  async card(viewerId: string, username: string): Promise<Out<ProfileCard>> {
    if (!validIds(viewerId)) return fail('NOT_FOUND');
    return this.guard('discovery.card', async () => {
      const f = await findByUsername(this.pool, viewerId, username);
      if (!f) return fail('NOT_FOUND');
      const id = f.targetId;
      const { rows } = await this.pool.query(
        `SELECT u.headline, u.location_text, u.distinguishing_note, u.created_at, i.method AS identity_method, u.show_contact_verified, u.show_identity_check, u.show_account_age,
                (u.created_at <= now() - make_interval(days => $2::int)) AS old_enough,
                (u.username_changed_at IS NULL OR u.username_changed_at <= now() - make_interval(days => $2::int)) AS name_settled,
                EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')) AS contact,
                i.verified_at AS identity_at,
                (SELECT count(*)::int FROM users o WHERE o.id <> u.id AND o.id <> $3 AND ${eligibleTarget('o', '$3')}
                    AND lower(o.display_name) = lower(u.display_name)) AS similar
           FROM users u LEFT JOIN identity_checks i ON i.user_id = u.id AND i.status = 'verified' AND i.expires_at > now() AND i.verified_name = u.display_name
          WHERE u.id = $1`, [id, ESTABLISHED_DAYS, viewerId]);
      const u = rows[0]!;
      if (id !== viewerId) await metric(this.pool, 'profile_viewed').catch(() => undefined); // a daily total only: never who looked at whom
      const [affs, comms, mutuals, rel] = await Promise.all([
        this.pool.query(VISIBLE_AFFILIATIONS, [[id]]),
        this.pool.query(`SELECT k.name FROM community_members m JOIN communities k ON k.id = m.community_id AND k.status = 'approved' WHERE m.user_id = $1 AND m.status = 'active' AND m.show_membership ORDER BY lower(k.name) LIMIT 5`, [id]),
        this.pool.query(MUTUALS, [viewerId, id]),
        this.pool.query(`SELECT verification_status FROM relationships WHERE revoked_at IS NULL AND direction = 'mutual' AND ((source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1))
            AND NOT (verification_status <> 'confirmed' AND confirm_by IS NOT NULL AND confirm_by <= now()) AND (expires_at IS NULL OR expires_at > now()) LIMIT 1`, [viewerId, id]),
      ]);
      const evidence: Evidence[] = [];
      if (u.show_contact_verified === true && u.contact === true) evidence.push({ kind: 'contact', label: 'Email confirmed' });
      if (u.show_identity_check === true && u.identity_at !== null) evidence.push({ kind: 'identity', label: u.identity_method === 'document_photo_review' ? 'Identity checked' : 'Identity checked by a reviewer', detail: u.identity_method === 'document_photo_review' ? 'A photographed document was compared with a live picture and the name, by software or a reviewer. This does not prove the document is genuine. No copy is kept.' : 'A reviewer saw an identity document live and compared the person and name. No copy is kept.', at: iso(u.identity_at)! });
      const pub = (await publicChecks(this.pool, [id])).get(id), says = await this.pool.query(`SELECT value, self_text FROM profile_gender WHERE user_id = $1 AND shown`, [id]).then((r) => r.rows[0], () => undefined);
      const gender = says ? (says.value === 'self_described' ? optStr(says.self_text) : says.value === 'man' ? 'Man' : says.value === 'woman' ? 'Woman' : null) : null;
      if (pub?.live) evidence.push({ kind: 'live', label: 'Live person confirmed', detail: 'A person followed movements in front of a camera. It does not say who they are.' });
      if (pub?.photo) evidence.push({ kind: 'photo', label: 'Profile photo matched', detail: 'The live person looked like this profile photo. It does not show their name, or that the photo is unedited.' });
      if (pub?.age) evidence.push({ kind: 'age', label: 'Age checked', detail: 'A document showed 18 or older, checked by software or a reviewer. The birth date is not kept.' });
      if (f.person.communityConfirmed === true) evidence.push({ kind: 'community_signal', label: 'Has mutually confirmed connections', detail: 'A relationship signal. It does not prove who this person is.' });
      for (const k of comms.rows) evidence.push({ kind: 'community', label: `Member of ${asStr(k.name)}` });
      for (const m of mutuals.rows) evidence.push({ kind: 'mutual', label: `You both know ${asStr(m.display_name)}` });
      if (u.show_account_age === true && u.old_enough === true) {
        evidence.push({ kind: 'account_age', label: `On Olora since ${new Date(iso(u.created_at)!).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}` });
        if (u.name_settled === true) evidence.push({ kind: 'username', label: `Same username for at least ${ESTABLISHED_DAYS} days` });
      }
      const status = rel.rows[0] ? asStr(rel.rows[0].verification_status) === 'confirmed' ? 'confirmed' as const : 'pending' as const : 'none' as const;
      // Locked until the two are connected: only the name, picture, username and the trust badges the owner chose to show.
      const locked = status !== 'confirmed';
      return ok({ displayName: f.person.displayName, avatarUrl: f.person.avatarUrl, username: f.person.username!, headline: locked ? null : optStr(u.headline), location: locked ? null : optStr(u.location_text), gender: locked ? null : gender,
        distinguishingNote: locked ? null : optStr(u.distinguishing_note), evidence: locked ? evidence.filter((e) => ['contact', 'identity', 'live', 'photo', 'age'].includes(e.kind)) : evidence, universities: locked ? [] : affs.rows.map((a) => `${asStr(a.name)}, ${a.country_name ? asStr(a.country_name) : asStr(a.country)}`), similarNames: Number(u.similar), existing: status, route: await this.route(viewerId, id), locked });
    });
  }

  /** The viewer says "yes, that is who I meant". Only an aggregate daily count is kept for analytics. */
  async confirm(viewerId: string, username: string): Promise<Out<{ confirmed: true }>> {
    if (!validIds(viewerId)) return fail('NOT_FOUND');
    return this.tx<{ confirmed: true }>('discovery.confirm', async (c: PgQueryable) => {
      const f = await findByUsername(c, viewerId, username);
      if (!f) return fail('NOT_FOUND');
      const first = await c.query(`INSERT INTO rate_limit_buckets (key, n, reset_at) VALUES ($1, 1, now() + interval '1 day')
        ON CONFLICT (key) DO UPDATE SET reset_at = EXCLUDED.reset_at, n = 1 WHERE rate_limit_buckets.reset_at <= now() RETURNING key`, [sha256(`disc:${viewerId}:${f.targetId}`)]);
      if (first.rows[0]) await metric(c, 'discovery_confirmed');
      return ok({ confirmed: true as const });
    });
  }

  /** Search by name or username (a full username always matches; a start of a name or username matches only people who turned "findable by name" ON). At most ten results; nothing is ever chosen automatically. */
  async search(viewerId: string, query: string, communityId?: string, universityId?: string): Promise<Out<{ results: SearchResult[]; more: boolean }>> {
    if (!validIds(viewerId) || (communityId !== undefined && !validIds(communityId)) || (universityId !== undefined && !validIds(universityId))) return fail('NOT_FOUND');
    const q = query.normalize('NFKC').toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ').trim();
    // A university filter is a real FILTER: only people who chose to show that university are returned. It may be used without a name, never to list everyone.
    if (q.length < NAME_QUERY_MIN && !(universityId && q.length === 0)) return fail('INVALID_INPUT');
    return this.guard('discovery.search', async () => {
      if (this.requireContact) {
        const v = await this.pool.query(`SELECT 1 FROM contact_verifications WHERE user_id = $1`, [viewerId]);
        if (!v.rows[0]) return fail('CONTACT_NOT_VERIFIED');
      }
      const like = q.replace(/[\\%_]/g, '\\$&');
      let community: string | null = null;
      if (communityId) {
        // The filter is usable only by a member of that community. It is a real FILTER: only active members who chose to show their membership are returned, never non-members, and nothing says who is merely hidden.
        const k = await this.pool.query(`SELECT c.name FROM communities c JOIN community_members m ON m.community_id = c.id AND m.user_id = $1 AND m.status = 'active' WHERE c.id = $2 AND c.status = 'approved'`, [viewerId, communityId]);
        if (!k.rows[0]) return fail('NOT_FOUND');
        community = asStr(k.rows[0].name);
      }
      const { rows } = await this.pool.query(
        `SELECT u.id, u.display_name, u.avatar_url, u.username, u.headline, u.location_text, u.distinguishing_note,
                (u.show_contact_verified AND EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex'))) AS shown_contact,
                (u.show_identity_check AND EXISTS (SELECT 1 FROM identity_checks i WHERE i.user_id = u.id AND i.status = 'verified' AND i.expires_at > now() AND i.verified_name = u.display_name)) AS shown_identity,
                ($4::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM community_members m WHERE m.community_id = $4 AND m.user_id = u.id AND m.status = 'active' AND m.show_membership)) AS in_community
           FROM users u
          WHERE ${eligibleTarget('u', '$1')}
            AND (($5::uuid IS NOT NULL AND $2 = '') OR u.username = $2 OR u.username LIKE $3 || '%' OR lower(u.display_name) LIKE $3 || '%' OR lower(u.display_name) LIKE '% ' || $3 || '%')
            AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM community_members m WHERE m.community_id = $4 AND m.user_id = u.id AND m.status = 'active' AND m.show_membership))
            AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM profile_universities p WHERE p.user_id = u.id AND p.institution_id = $5 AND p.visible))
          ORDER BY (u.username = $2) DESC, (u.username LIKE $3 || '%') DESC, in_community DESC, lower(u.display_name), u.username LIMIT 31`, [viewerId, q, like, communityId ?? null, universityId ?? null]);
      const candidates = rows.slice(0, 30);
      const ids = candidates.map((r) => asStr(r.id));
      const mine = await this.pool.query(`SELECT institution_id FROM profile_universities WHERE user_id = $1`, [viewerId]);
      const myInst = new Set(mine.rows.map((r) => asStr(r.institution_id)));
      const affs = ids.length ? (await this.pool.query(VISIBLE_AFFILIATIONS, [ids])).rows : [];
      // One query for every candidate's mutual connections (was one per candidate). Routes come from the graph engine one snapshot at a time, so they run in small groups.
      const mutualRows = ids.length ? (await this.pool.query(MUTUALS_BATCH, [viewerId, ids])).rows : [];
      const mutualCount = new Map<string, number>();
      for (const m of mutualRows) { const k = asStr(m.target_id), n = mutualCount.get(k) ?? 0; if (n < 5) mutualCount.set(k, n + 1); }
      const routes = new Map<string, ProfileCard['route']>();
      for (let i = 0; i < ids.length; i += 5) await Promise.all(ids.slice(i, i + 5).map(async (id) => { routes.set(id, await this.route(viewerId, id)); }));
      const checked = await publicChecks(this.pool, ids), items = [];
      for (const r of candidates) {
        const id = asStr(r.id), own = affs.filter((a) => a.user_id === id);
        const route = routes.get(id) ?? 'none';
        const mutuals = mutualCount.get(id) ?? 0, mutual = mutuals > 0;
        const shared = own.find((a) => myInst.has(asStr(a.institution_id)));
        const signals: Signals = { exactUsername: r.username === q, nameMatch: nameMatch(asStr(r.display_name), q), sharedAffiliation: shared ? asStr(shared.name) : null,
          hasMutualConnection: mutual, routeAvailable: route === 'available', sharedCommunity: r.in_community === true ? community : null,
          completeness: [r.avatar_url, r.headline, r.location_text].filter((x) => x !== null).length };
        items.push({ signals, emailConfirmed: r.shown_contact === true, identityChecked: r.shown_identity === true, photoConfirmed: checked.get(id)?.photo === true, ageChecked: checked.get(id)?.age === true, mutuals, route, displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), username: asStr(r.username), headline: optStr(r.headline), location: optStr(r.location_text),
          distinguishingNote: optStr(r.distinguishing_note), affiliations: own.map((a) => `${asStr(a.name)}, ${a.country_name ? asStr(a.country_name) : asStr(a.country)}`) });
      }
      const linked = await connectedAmong(this.pool, viewerId, ids);
      const ranked = rankResults(items).map((x) => {
        const id = ids[candidates.findIndex((r) => r.username === x.username)]!;
        return linked.has(id) ? { ...x, locked: false } : { ...x, headline: null, location: null, distinguishingNote: null, affiliations: [], locked: true };
      });
      return ok({ results: ranked.slice(0, MAX_RESULTS).map(({ signals: _s, ...rest }) => rest), more: rows.length > MAX_RESULTS });
    });
  }
  /** Everyone who is available (visible AND findable by name, not blocked or restricted), A to Z, a page at a time. Profiles stay locked until connected.
   *  Privacy contract: name browsing and name prefixes follow the single discoverable switch; typing someone's EXACT username still finds them (the same rule as search()) because the username is the thing they shared. */
  async directory(viewerId: string, o: { after?: string; q?: string }): Promise<Out<{ people: DirectoryEntry[]; next: string | null }>> {
    if (!validIds(viewerId)) return fail('NOT_FOUND');
    let cur: { n: string; i: string } | null = null;
    if (o.after) {
      try { const j = JSON.parse(Buffer.from(o.after, 'base64url').toString('utf8')); if (typeof j.n === 'string' && validIds(j.i)) cur = { n: j.n.slice(0, 200), i: String(j.i) }; } catch { /* a bad cursor starts from the top */ }
      if (!cur) return fail('INVALID_INPUT');
    }
    const q = (o.q ?? '').normalize('NFKC').toLowerCase().replace(/^@/, '').replace(/\s+/g, ' ').trim();
    const like = q ? q.replace(/[\\%_]/g, '\\$&') : null;
    return this.guard('discovery.directory', async () => {
      if (this.requireContact) {
        const v = await this.pool.query(`SELECT 1 FROM contact_verifications WHERE user_id = $1`, [viewerId]);
        if (!v.rows[0]) return fail('CONTACT_NOT_VERIFIED');
      }
      const { rows } = await this.pool.query(
        `SELECT u.id, u.display_name, u.avatar_url, u.username, u.headline, lower(u.display_name) AS sort_name,
                (SELECT CASE WHEN r.verification_status = 'confirmed' THEN 'confirmed' ELSE 'pending' END FROM relationships r
                  WHERE r.revoked_at IS NULL AND r.direction = 'mutual' AND ((r.source_user_id = $1 AND r.target_user_id = u.id) OR (r.source_user_id = u.id AND r.target_user_id = $1))
                    AND NOT (r.verification_status <> 'confirmed' AND r.confirm_by IS NOT NULL AND r.confirm_by <= now()) AND (r.expires_at IS NULL OR r.expires_at > now()) LIMIT 1) AS rel
           FROM users u
          WHERE ${eligibleTarget('u', '$1')}
            AND ($2::text IS NULL OR (lower(u.display_name), u.id) > ($2::text, $3::uuid))
            AND ($4::text IS NULL OR u.username LIKE $4 || '%' OR lower(u.display_name) LIKE $4 || '%' OR lower(u.display_name) LIKE '% ' || $4 || '%' OR u.username = $5::text)
          ORDER BY lower(u.display_name), u.id LIMIT ${DIRECTORY_PAGE + 1}`, [viewerId, cur?.n ?? null, cur?.i ?? null, like, q || null]);
      const page = rows.slice(0, DIRECTORY_PAGE), last = page[page.length - 1];
      const people: DirectoryEntry[] = page.map((r) => {
        const existing = r.rel === 'confirmed' ? 'confirmed' as const : r.rel === 'pending' ? 'pending' as const : 'none' as const;
        return { displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), username: asStr(r.username), headline: existing === 'confirmed' ? optStr(r.headline) : null, existing, locked: existing !== 'confirmed' };
      });
      return ok({ people, next: rows.length > DIRECTORY_PAGE && last ? Buffer.from(JSON.stringify({ n: asStr(last.sort_name), i: asStr(last.id) }), 'utf8').toString('base64url') : null });
    });
  }
}
