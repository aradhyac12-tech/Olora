// Two opt-in ways to be found, both OFF until the person turns them on. Neither creates a connection: they only put a name in front of someone,
// who then uses the normal profile check and request flow.
//  - Address book: the phone sends one-way hashes of email addresses and phone numbers; we match only values their owners confirmed AND chose to be findable by.
//    Two SEPARATE permissions: INBOUND (people_finding.by_contacts / by_phone: may OTHERS find me) and OUTBOUND (may I scan MY contacts). Outbound needs no inbound opt-in and creates none.
//  - Nearby: only a ~1 km grid cell is stored (never the position), it expires after 30 minutes, and only people who also share theirs can see it.
import { BaseService, sha256, validIds, optStr } from '../trust/common.ts';
import type { SocialPool } from '../social/db.ts';
import type { Logger } from '../introductions/logger.ts';
import { SHARED_COMMUNITY, VIA_PATH } from './opportunities.ts';
import { eligibleTarget } from './eligibility.ts';
import { normalizeEmail, tokenOf, type Channel, type MatchKeys } from './matchTokens.ts';
import { asStr, fail, ok, TxAbort, type Out } from '../social/db.ts';

/** Phase 4.1: how many DIFFERENT areas one account may place itself in per day. Moving between a few places is normal; sweeping many cells to see who is where is not. */
export const MAX_CELL_MOVES_PER_DAY = 12;
export const MAX_HASHES = 100, MAX_PEOPLE = 30, MAX_CONTACT_RESULTS = 200, NEARBY_MINUTES = 30;
/** Per member per day: how many values may be checked and how many members may be revealed. A real address book stays far below both; a guessing run does not. */
export const DAILY_HASHES = 20_000, DAILY_MATCHES = 300;
export interface FindingSettings { byContacts: boolean; byPhone: boolean; nearby: boolean }
/** `via` is kept for older clients (the first matching channel). `matchedBy` lists EVERY channel that matched, so one person is one card even when both their email and phone were in the address book. */
export interface PersonLite { displayName: string; avatarUrl: string | null; username: string; headline: string | null; via?: Channel; matchedBy?: Channel[]; why?: string[] }
/** Cell index in hundredths of a degree. Computed here, so the precise position is never stored. */
export const cellOf = (lat: number, lon: number): { la: number; lo: number } => ({ la: Math.floor((lat + 90) * 100) - 9000, lo: Math.floor((lon + 180) * 100) - 18000 });

const VISIBLE = eligibleTarget('u', '$1');
const lite = (r: Record<string, unknown>): PersonLite => ({ displayName: asStr(r.display_name), avatarUrl: optStr(r.avatar_url), username: asStr(r.username), headline: optStr(r.headline) });

export class FindingService extends BaseService {
  private readonly keys: MatchKeys | null;
  constructor(pool: SocialPool, keys: MatchKeys | null, logger?: Logger) { super(pool, logger); this.keys = keys; }

  async settings(userId: string): Promise<Out<FindingSettings>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('finding.get', async () => {
      const { rows } = await this.pool.query('SELECT by_contacts, by_phone, nearby FROM people_finding WHERE user_id = $1', [userId]);
      return ok({ byContacts: rows[0]?.by_contacts === true, byPhone: rows[0]?.by_phone === true, nearby: rows[0]?.nearby === true });
    });
  }

  async setSettings(userId: string, patch: Partial<FindingSettings>): Promise<Out<FindingSettings>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    if ((patch.byContacts || patch.byPhone) && !this.keys) return fail('DELIVERY_UNAVAILABLE'); // matching is off on a server that has no key
    const out = await this.tx<FindingSettings>('finding.set', async (c) => {
      const cur = await c.query('SELECT by_contacts, by_phone, nearby FROM people_finding WHERE user_id = $1 FOR UPDATE', [userId]);
      const by = patch.byContacts ?? (cur.rows[0]?.by_contacts === true), ph = patch.byPhone ?? (cur.rows[0]?.by_phone === true), near = patch.nearby ?? (cur.rows[0]?.nearby === true);
      await c.query(`INSERT INTO people_finding (user_id, by_contacts, by_phone, nearby) VALUES ($1,$2,$3,$4)
        ON CONFLICT (user_id) DO UPDATE SET by_contacts = EXCLUDED.by_contacts, by_phone = EXCLUDED.by_phone, nearby = EXCLUDED.nearby, updated_at = now()`, [userId, by, ph, near]);
      if (!near) await c.query('DELETE FROM nearby_presence WHERE user_id = $1', [userId]); // turning it off removes the place at once
      // The matching tokens of a channel that is now OFF are deleted in the SAME transaction as the setting, so there is no moment in which the setting says "off" and the tokens still match.
      if (!by) await c.query(`DELETE FROM contact_match_tokens WHERE user_id = $1 AND channel = 'email'`, [userId]);
      if (!ph) await c.query(`DELETE FROM contact_match_tokens WHERE user_id = $1 AND channel = 'phone'`, [userId]);
      return ok({ byContacts: by, byPhone: ph, nearby: near });
    });
    if (out.ok && (out.value.byContacts || out.value.byPhone)) await this.ensureTokens([userId]).catch((e) => this.log.error('finding.tokens.error', { code: (e as { code?: string }).code ?? 'unknown' }));
    return out;
  }

  /** Make sure each member who can be found by contacts has a current token for every verified channel. Values are read here, hashed here and never logged. */
  async ensureTokens(userIds: string[]): Promise<number> {
    const keys = this.keys; if (!keys || !userIds.length) return 0;
    const sha = sha256;
    const { rows } = await this.pool.query(
      `SELECT u.id, u.email, uc.phone,
              EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')) AS email_ok,
              (uc.verified_at IS NOT NULL) AS phone_ok, f.by_contacts AS byc, f.by_phone AS byp
         FROM users u JOIN people_finding f ON f.user_id = u.id AND (f.by_contacts OR f.by_phone) LEFT JOIN user_contacts uc ON uc.user_id = u.id
        WHERE u.id = ANY($1::uuid[]) AND u.account_status = 'active'`, [userIds]);
    let made = 0;
    for (const r of rows) {
      const todo: [Channel, string][] = [];
      const em = r.byc === true && r.email_ok === true && typeof r.email === 'string' ? normalizeEmail(r.email) : null; if (em) todo.push(['email', sha(em)]);
      if (r.byp === true && r.phone_ok === true && typeof r.phone === 'string') todo.push(['phone', sha(r.phone)]);
      for (const [ch, h] of todo) for (const k of keys.all) {
        // Re-check the live opt-in AND the exact verified value at insertion time. Lock the settings and user rows (and the phone row for phone tokens):
        // an opt-out, email change, or phone replacement in flight must finish first, after which PostgreSQL re-evaluates this predicate against the new state.
        // The value parameter prevents a token derived from the initial SELECT from being inserted after that value has changed.
        // The verification row is locked FOR SHARE too: a revocation in flight (DELETE) must finish first, after which the row is gone and nothing is inserted (Gate 4-6: without it an orphan token survived the revocation).
        const value = ch === 'email' ? r.email : r.phone;
        const res = await this.pool.query(`INSERT INTO contact_match_tokens (user_id, channel, key_version, token)
          SELECT $1::uuid, $2::text, $3::smallint, $4::bytea
           WHERE EXISTS (
             SELECT 1 FROM people_finding f JOIN users u ON u.id = f.user_id
              WHERE f.user_id = $1::uuid AND u.account_status = 'active'
                AND (($2::text = 'email' AND f.by_contacts AND u.email = $5::text
                      AND EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex') FOR SHARE))
                  OR ($2::text = 'phone' AND f.by_phone
                      AND EXISTS (SELECT 1 FROM user_contacts uc WHERE uc.user_id = u.id AND uc.phone = $5::text AND uc.verified_at IS NOT NULL FOR SHARE)))
              FOR SHARE OF f, u
           )
          ON CONFLICT (user_id, channel, key_version) DO NOTHING RETURNING 1`, [r.id, ch, k.version, tokenOf(k, ch, h), value]);
        made += res.rows.length;
      }
    }
    return made;
  }

  /** Bounded upkeep, run on a timer (never inside a request): backfill missing tokens, drop tokens of retired key versions and stale usage rows, drop expired presence. */
  async maintain(): Promise<{ backfilled: number; retired: number }> {
    let backfilled = 0, retired = 0;
    await this.pool.query('DELETE FROM nearby_presence WHERE user_id IN (SELECT user_id FROM nearby_presence WHERE expires_at <= now() LIMIT 1000)');
    await this.pool.query(`DELETE FROM contact_match_usage WHERE day < current_date - 7`);
    if (!this.keys) return { backfilled, retired };
    const versions = this.keys.all.map((k) => k.version);
    retired = (await this.pool.query(`DELETE FROM contact_match_tokens WHERE NOT (key_version = ANY($1::smallint[])) RETURNING 1`, [versions])).rows.length;
    for (let round = 0; round < 20; round++) {
      const { rows } = await this.pool.query(
        `SELECT f.user_id FROM people_finding f JOIN users u ON u.id = f.user_id AND u.account_status = 'active' LEFT JOIN user_contacts uc ON uc.user_id = f.user_id
          WHERE ((f.by_contacts AND EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')))
              OR (f.by_phone AND uc.verified_at IS NOT NULL))
            AND NOT EXISTS (SELECT 1 FROM contact_match_tokens t WHERE t.user_id = f.user_id AND t.key_version = $1)
          ORDER BY f.user_id LIMIT 200`, [this.keys.current.version]);
      if (!rows.length) break;
      const n = await this.ensureTokens(rows.map((r) => String(r.user_id))); backfilled += n;
      if (n === 0) break;
    }
    return { backfilled, retired };
  }

  /**
   * `emails` and `phones` are sha256 of the normalised value, made on the phone. The server turns each into a keyed token and probes the index.
   * REQUESTER (outbound): any signed-in account whose own email is verified may scan its OWN contacts, whatever its inbound settings are. That never makes the requester findable.
   *   Which channels are scanned is decided by what is sent: emails only, phones only, or both.
   * TARGET (inbound): a person is returned only if THEY opted in for that channel (live check, not just a stored token), the value is still verified, they are active, visible,
   *   not blocked either way and not suspended or restricted. A person who matches on both channels is ONE result with `matchedBy` listing both.
   */
  async matchContacts(userId: string, input: { emails: string[]; phones: string[] }): Promise<Out<{ people: PersonLite[]; truncated: boolean }>> {
    const { emails, phones } = input;
    if (!validIds(userId) || emails.length + phones.length > MAX_HASHES) return fail('INVALID_INPUT');
    const keys = this.keys; if (!keys) return fail('DELIVERY_UNAVAILABLE');
    return this.guard('finding.contacts', async () => {
      // Requester eligibility is its own check and does not read people_finding at all.
      const me = await this.pool.query(
        `SELECT EXISTS (SELECT 1 FROM contact_verifications v JOIN users u ON u.id = v.user_id WHERE v.user_id = $1 AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')) AS verified,
                EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND u.account_status = 'active') AS active`, [userId]);
      if (me.rows[0]?.active !== true) return fail('FORBIDDEN');
      if (me.rows[0]?.verified !== true) return fail('CONTACT_NOT_VERIFIED'); // raises the cost of throw-away accounts used to guess addresses
      const useEmail = emails.length > 0, usePhone = phones.length > 0;
      const submitted = emails.length + phones.length;
      if (!submitted) return ok({ people: [], truncated: false });
      const ch: string[] = [], ver: number[] = [], tok: Buffer[] = [];
      const add = (channel: Channel, hs: string[]) => { for (const h of new Set(hs)) for (const k of keys.all) { ch.push(channel); ver.push(k.version); tok.push(tokenOf(k, channel, h)); } };
      if (useEmail) add('email', emails); if (usePhone) add('phone', phones);
      // The daily budget is reserved and spent in ONE transaction. The usage row is locked by the first statement, so two requests from the same account run one after the other,
      // each sees what the other revealed, and the query is capped at what is left. A request that fails or is refused rolls back and spends nothing.
      return this.tx<{ people: PersonLite[]; truncated: boolean }>('finding.contacts.budget', async (c) => {
        const spent = await c.query(
          `INSERT INTO contact_match_usage (user_id, day, hashes) VALUES ($1, current_date, $2)
           ON CONFLICT (user_id, day) DO UPDATE SET hashes = contact_match_usage.hashes + EXCLUDED.hashes RETURNING hashes, matched`, [userId, submitted]);
        const left = DAILY_MATCHES - Number(spent.rows[0]!.matched);
        if (Number(spent.rows[0]!.hashes) > DAILY_HASHES || left <= 0) throw new TxAbort(fail('RATE_LIMITED'));
        const cap = Math.min(MAX_CONTACT_RESULTS, left);
        // One row per PERSON (GROUP BY), with every channel that matched. The reveal budget counts people, never channels, so a double match costs one.
        const { rows } = await c.query(
          `SELECT u.id, u.display_name, u.avatar_url, u.username, u.headline, array_agg(DISTINCT t.channel ORDER BY t.channel) AS channels
             FROM unnest($2::text[], $3::smallint[], $4::bytea[]) AS q(channel, version, token)
             JOIN contact_match_tokens t ON t.channel = q.channel AND t.key_version = q.version AND t.token = q.token
             JOIN people_finding f ON f.user_id = t.user_id AND ((t.channel = 'email' AND f.by_contacts) OR (t.channel = 'phone' AND f.by_phone))
             JOIN users u ON u.id = t.user_id
            WHERE u.id <> $1 AND ${VISIBLE}
              AND ((t.channel = 'email' AND EXISTS (SELECT 1 FROM contact_verifications v WHERE v.user_id = u.id AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')))
                OR (t.channel = 'phone' AND EXISTS (SELECT 1 FROM user_contacts uc WHERE uc.user_id = u.id AND uc.verified_at IS NOT NULL)))
            GROUP BY u.id, u.display_name, u.avatar_url, u.username, u.headline
            ORDER BY lower(u.display_name), u.username, u.id LIMIT ${cap + 1}`, [userId, ch, ver, tok]);
        const truncated = rows.length > cap, shown = rows.slice(0, cap);
        await c.query(`UPDATE contact_match_usage SET matched = matched + $2 WHERE user_id = $1 AND day = current_date`, [userId, shown.length]);
        return ok({ people: shown.map((r) => { const matchedBy = (r.channels as string[]).filter((x): x is Channel => x === 'email' || x === 'phone'); return { ...lite(r), via: matchedBy[0], matchedBy }; }), truncated });
      });
    });
  }

  /** Remember a coarse area for 30 minutes. Only possible while "Nearby" is on. */
  async here(userId: string, lat: number, lon: number): Promise<Out<{ until: string }>> {
    if (!validIds(userId) || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return fail('INVALID_INPUT');
    const { la, lo } = cellOf(lat, lon);
    // The movement budget is a counter keyed by a hash of the account (no location is stored in it) and is only spent when the area actually changes AND the account has opted in.
    // It limits how many distinct cells one account can look from, which is what turns "nearby" into a map-scanning tool; it does not claim to stop many accounts working together
    // (see docs/PHASE4_1_CONTACT_NEARBY_HARDENING.md). Everything runs in one transaction: a refusal spends nothing and stores nothing.
    return this.tx<{ until: string }>('finding.here', async (c) => {
      // Locking the account's own setting first makes its simultaneous updates queue. Without it the first-ever update (no presence row to lock yet) took the two rows below in the opposite order and deadlocked.
      const opted = await c.query(`SELECT 1 FROM people_finding WHERE user_id = $1 AND nearby FOR UPDATE`, [userId]);
      if (!opted.rows[0]) throw new TxAbort(fail('FORBIDDEN'));
      const prev = await c.query(`SELECT cell_lat, cell_lon FROM nearby_presence WHERE user_id = $1 FOR UPDATE`, [userId]);
      const moved = !prev.rows[0] || Number(prev.rows[0].cell_lat) !== la || Number(prev.rows[0].cell_lon) !== lo;
      if (moved) {
        const b = await c.query(
          `INSERT INTO rate_limit_buckets (key, n, reset_at) VALUES ($1, 1, now() + interval '1 day')
           ON CONFLICT (key) DO UPDATE SET n = CASE WHEN rate_limit_buckets.reset_at <= now() THEN 1 ELSE rate_limit_buckets.n + 1 END,
                                           reset_at = CASE WHEN rate_limit_buckets.reset_at <= now() THEN now() + interval '1 day' ELSE rate_limit_buckets.reset_at END
           RETURNING n`, [sha256(`nearmove:${userId}`)]);
        if (Number(b.rows[0]!.n) > MAX_CELL_MOVES_PER_DAY) throw new TxAbort(fail('RATE_LIMITED'));
      }
      const { rows } = await c.query(
        `INSERT INTO nearby_presence (user_id, cell_lat, cell_lon, seen_at, expires_at) VALUES ($1, $2, $3, now(), now() + make_interval(mins => ${NEARBY_MINUTES}))
         ON CONFLICT (user_id) DO UPDATE SET cell_lat = EXCLUDED.cell_lat, cell_lon = EXCLUDED.cell_lon, seen_at = EXCLUDED.seen_at, expires_at = EXCLUDED.expires_at
         RETURNING expires_at`, [userId, la, lo]);
      return ok({ until: new Date(String(rows[0]!.expires_at)).toISOString() });
    });
  }

  /**
   * People whose shared area is next to yours, most relevant first. Only people who ALSO share an area are listed.
   * Order (all of it explained to the viewer): a confirmed route to them (3), a shared community (2), a shared interest (1), a place shared in the last 10 minutes (1).
   * "Next to" is measured in the stored cells: about one cell (~1.1 km) north-south, and east-west scaled by latitude, with the 180° line wrapped. No distance is returned.
   */
  async nearby(userId: string): Promise<Out<{ people: PersonLite[] }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('finding.nearby', async () => {
      const { rows } = await this.pool.query(
        `WITH me AS (SELECT cell_lat, cell_lon FROM nearby_presence WHERE user_id = $1 AND expires_at > now()),
              near AS (
                SELECT p.user_id, p.seen_at FROM me m JOIN nearby_presence p
                  ON p.user_id <> $1 AND p.expires_at > now() AND p.cell_lat BETWEEN m.cell_lat - 1 AND m.cell_lat + 1
                 AND LEAST(abs(p.cell_lon - m.cell_lon), 36000 - abs(p.cell_lon - m.cell_lon)) <= GREATEST(1, LEAST(60, ceil(1.0 / GREATEST(cos(radians(m.cell_lat / 100.0 + 0.005)), 0.0167))))
                 AND LEAST(abs(p.cell_lon - m.cell_lon), 36000 - abs(p.cell_lon - m.cell_lon)) * cos(radians(m.cell_lat / 100.0 + 0.005)) <= 1.0001 )
         SELECT u.display_name, u.avatar_url, u.username, u.headline, n.seen_at,
                ${VIA_PATH} AS via_path, ${SHARED_COMMUNITY} AS shared_community,
                (pd.show_interests AND EXISTS (SELECT 1 FROM unnest(pd.interests) i WHERE lower(i) = ANY (SELECT lower(x) FROM profile_discovery me2, unnest(me2.interests) x WHERE me2.user_id = $1))) AS shared_interest
           FROM near n JOIN people_finding f ON f.user_id = n.user_id AND f.nearby JOIN users u ON u.id = n.user_id LEFT JOIN profile_discovery pd ON pd.user_id = u.id
          WHERE ${VISIBLE}
          ORDER BY ((${VIA_PATH})::int * 3 + (${SHARED_COMMUNITY} IS NOT NULL)::int * 2 + COALESCE((pd.show_interests AND EXISTS (SELECT 1 FROM unnest(pd.interests) i WHERE lower(i) = ANY (SELECT lower(x) FROM profile_discovery me2, unnest(me2.interests) x WHERE me2.user_id = $1))), false)::int
                   + (n.seen_at > now() - interval '10 minutes')::int) DESC, n.seen_at DESC, u.id LIMIT ${MAX_PEOPLE}`, [userId]);
      return ok({ people: rows.map((r) => {
        const why: string[] = [];
        if (r.via_path === true) why.push('You have a confirmed route to them through someone you both trust');
        if (r.shared_community) why.push(`You are both in ${asStr(r.shared_community)}`);
        if (r.shared_interest === true) why.push('You share an interest');
        why.push(Date.now() - new Date(String(r.seen_at)).getTime() < 10 * 60_000 ? 'Shared their area in the last 10 minutes' : 'Is sharing their area now');
        return { ...lite(r), why };
      }) });
    });
  }
}
