// University directory and profile universities. A university here is something a person says about themselves; nothing proves it.
// Search reads only local PostgreSQL rows. Missing institutions can be requested; a request is never trusted until an administrator approves it.
import { BaseService, hasRole, trustAudit, validIds } from '../trust/common.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import { hostOf, httpsUrl, norm } from './normalize.ts';

export interface DirectoryEntry { id: string; name: string; nameLocal: string | null; country: string; countryName: string | null; region: string | null; city: string | null; website: string | null; category: string | null }
export interface CountryItem { code: string; name: string; count: number }
export interface ProfileUniversity { id: string; institution: DirectoryEntry; programme: string | null; faculty: string | null; department: string | null; startYear: number | null; endYear: number | null; current: boolean; visible: boolean }
export interface UniversityInput { institutionId: string; programme?: string | null; faculty?: string | null; department?: string | null; startYear?: number | null; endYear?: number | null; current?: boolean; visible?: boolean }
const MAX_PER_PERSON = 5, LISTED = `i.status = 'approved' AND i.active AND i.lifecycle = 'active' AND i.country IS NOT NULL`;
const entry = (r: Record<string, unknown>): DirectoryEntry => ({ id: asStr(r.id), name: asStr(r.name), nameLocal: r.name_local === null ? null : asStr(r.name_local), country: asStr(r.country), countryName: r.country_name === null ? null : asStr(r.country_name),
  region: r.region === null ? null : asStr(r.region), city: r.city === null ? null : asStr(r.city), website: r.website === null ? null : asStr(r.website), category: r.category === null ? null : asStr(r.category) });
const COLS = `i.id, i.name, i.name_local, i.country, i.country_name, i.region, i.city, i.website, i.category`;
const txt = (v: string | null | undefined): string | null => { const t = (v ?? '').trim().replace(/\s+/g, ' '); return t ? t : null; };
let regionNames: Intl.DisplayNames | null = null;
const countryName = (code: string): string => { try { regionNames ??= new Intl.DisplayNames(['en'], { type: 'region' }); return regionNames.of(code) ?? code; } catch { return code; } };

export class DirectoryService extends BaseService {
  constructor(pool: SocialPool, logger?: Logger) { super(pool, logger); }

  /** Countries that have at least one listed institution. Every country and territory is selectable once its data has been imported. */
  countries(): Promise<Out<{ countries: CountryItem[] }>> {
    return this.guard('directory.countries', async () => {
      const { rows } = await this.pool.query(`SELECT i.country AS code, max(i.country_name) AS name, count(*)::int AS n FROM institutions i WHERE ${LISTED} GROUP BY i.country`);
      const list = rows.map((r) => ({ code: asStr(r.code), name: r.name ? asStr(r.name) : countryName(asStr(r.code)), count: Number(r.n) })).sort((a, b) => a.name.localeCompare(b.name));
      return ok({ countries: list });
    });
  }

  /** Stable, duplicate-free search inside one country. Order: names starting with the text, then aliases starting with it, then names containing it. The cursor continues exactly where the last page ended. */
  search(input: { country: string; q?: string; after?: string; limit?: number }): Promise<Out<{ universities: DirectoryEntry[]; next: string | null }>> {
    if (!/^[A-Z]{2}$/.test(input.country)) return Promise.resolve(fail('INVALID_INPUT'));
    const q = norm(input.q ?? '').slice(0, 80), limit = Math.max(1, Math.min(50, input.limit ?? 20));
    let cur: [number, string, string] | null = null;
    if (input.after) { try { const p = JSON.parse(Buffer.from(input.after, 'base64url').toString('utf8')) as [number, string, string]; if (Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'string' && typeof p[2] === 'string') cur = p; } catch { /* a bad cursor starts over */ } }
    return this.guard('directory.search', async () => {
      const like = q.replace(/[\\%_]/g, (m) => `\\${m}`);
      const { rows } = await this.pool.query(
        `SELECT * FROM (SELECT ${COLS}, i.name_norm,
            CASE WHEN $2::text = '' THEN 0 WHEN i.name_norm LIKE $3 || '%' THEN 0 WHEN EXISTS (SELECT 1 FROM institution_aliases a WHERE a.institution_id = i.id AND a.alias_norm LIKE $3 || '%') THEN 1 ELSE 2 END AS rank
          FROM institutions i WHERE ${LISTED} AND i.country = $1
            AND ($2::text = '' OR i.name_norm LIKE '%' || $3 || '%' OR EXISTS (SELECT 1 FROM institution_aliases a WHERE a.institution_id = i.id AND a.alias_norm LIKE '%' || $3 || '%'))) x
         WHERE ($4::int IS NULL OR (x.rank, x.name_norm, x.id::text) > ($4, $5, $6))
         ORDER BY x.rank, x.name_norm, x.id::text LIMIT ${limit + 1}`, [input.country, q, like, cur ? cur[0] : null, cur ? cur[1] : null, cur ? cur[2] : null]);
      const page = rows.slice(0, limit), more = rows.length > limit, last = page[page.length - 1];
      return ok({ universities: page.map(entry), next: more && last ? Buffer.from(JSON.stringify([Number(last.rank), asStr(last.name_norm), asStr(last.id)])).toString('base64url') : null });
    });
  }

  // -------------------------------------------------------------- missing institutions
  submit(userId: string, input: { name: string; country: string; website: string }): Promise<Out<{ id: string }>> {
    if (!validIds(userId) || !/^[A-Z]{2}$/.test(input.country)) return Promise.resolve(fail('INVALID_INPUT'));
    const name = txt(input.name), site = httpsUrl(input.website);
    if (!name || name.length < 2 || name.length > 160 || !site || !hostOf(site)) return Promise.resolve(fail('INVALID_INPUT'));
    return this.tx<{ id: string }>('directory.submit', async (c) => {
      const open = await c.query(`SELECT count(*)::int AS n FROM directory_submissions WHERE user_id = $1 AND status = 'pending'`, [userId]);
      if (Number(open.rows[0]!.n) >= 5) return fail('QUOTA_EXCEEDED');
      const same = await c.query(`SELECT 1 FROM institutions WHERE country = $1 AND name_norm = $2`, [input.country, norm(name)]);
      if (same.rows.length) return fail('ALREADY_EXISTS');
      const r = await c.query(`INSERT INTO directory_submissions (user_id, name, country, website) VALUES ($1,$2,$3,$4) RETURNING id`, [userId, name, input.country, site]);
      return ok({ id: asStr(r.rows[0]!.id) });
    }, fail('ALREADY_EXISTS'));
  }
  submissions(actorId: string): Promise<Out<{ submissions: Array<{ id: string; name: string; country: string; website: string; createdAt: string }> }>> {
    if (!validIds(actorId)) return Promise.resolve(fail('NOT_FOUND'));
    return this.guard('directory.submissions', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`SELECT id, name, country, website, created_at FROM directory_submissions WHERE status = 'pending' ORDER BY created_at LIMIT 100`);
      return ok({ submissions: rows.map((r) => ({ id: asStr(r.id), name: asStr(r.name), country: asStr(r.country), website: asStr(r.website), createdAt: new Date(r.created_at as string).toISOString() })) });
    });
  }
  /** Approving creates a directory entry marked "unconfirmed": it is listed so people can pick it, and it is never presented as an official or recognised record. */
  decideSubmission(actorId: string, id: string, approve: boolean): Promise<Out<{ institutionId: string | null }>> {
    if (!validIds(actorId, id)) return Promise.resolve(fail('NOT_FOUND'));
    return this.tx<{ institutionId: string | null }>('directory.decide', async (c) => {
      if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
      const s = await c.query(`SELECT name, country, website, status FROM directory_submissions WHERE id = $1 FOR UPDATE`, [id]);
      const row = s.rows[0]; if (!row) return fail('NOT_FOUND'); if (asStr(row.status) !== 'pending') return fail('INVALID_STATE');
      let instId: string | null = null;
      if (approve) {
        const nn = norm(asStr(row.name));
        const have = await c.query(`SELECT id FROM institutions WHERE country = $1 AND name_norm = $2`, [asStr(row.country), nn]);
        instId = have.rows[0] ? asStr(have.rows[0].id) : asStr((await c.query(`INSERT INTO institutions (name, type, status, country, website, name_norm, provenance, provenance_note)
          VALUES ($1,'university','approved',$2,$3,$4,'unconfirmed','member request, approved by an administrator') RETURNING id`, [asStr(row.name), asStr(row.country), asStr(row.website), nn])).rows[0]!.id);
      }
      await c.query(`UPDATE directory_submissions SET status = $2, institution_id = $3, decided_by = $4, decided_at = now() WHERE id = $1`, [id, approve ? 'approved' : 'rejected', instId, actorId]);
      await trustAudit(c, approve ? 'directory_submission_approved' : 'directory_submission_rejected', actorId, 'directory_submission', id);
      return ok({ institutionId: instId });
    });
  }

  // -------------------------------------------------------------- what a person says about themselves
  private async mineRows(c: PgQueryable, userId: string, onlyVisible: boolean): Promise<ProfileUniversity[]> {
    const { rows } = await c.query(`SELECT p.id AS pid, p.programme, p.faculty, p.department, p.start_year, p.end_year, p.current, p.visible, ${COLS}
      FROM profile_universities p JOIN institutions i ON i.id = p.institution_id WHERE p.user_id = $1 ${onlyVisible ? 'AND p.visible' : ''} ORDER BY p.current DESC, p.start_year DESC NULLS LAST, p.created_at`, [userId]);
    return rows.map((r) => ({ id: asStr(r.pid), institution: entry(r), programme: r.programme === null ? null : asStr(r.programme), faculty: r.faculty === null ? null : asStr(r.faculty), department: r.department === null ? null : asStr(r.department),
      startYear: r.start_year === null ? null : Number(r.start_year), endYear: r.end_year === null ? null : Number(r.end_year), current: r.current === true, visible: r.visible === true }));
  }
  mine(userId: string): Promise<Out<{ universities: ProfileUniversity[] }>> {
    if (!validIds(userId)) return Promise.resolve(fail('NOT_FOUND'));
    return this.guard('directory.mine', async () => ok({ universities: await this.mineRows(this.pool, userId, false) }));
  }
  /** What someone else may see: only entries the owner left visible. Connections see the programme details; everyone else sees the university and country only. */
  visibleOf(c: PgQueryable, targetId: string, connected: boolean): Promise<Array<{ name: string; country: string; programme: string | null; current: boolean }>> {
    return this.mineRows(c, targetId, true).then((l) => l.map((u) => ({ name: u.institution.name, country: u.institution.countryName ?? countryName(u.institution.country), programme: connected ? u.programme : null, current: u.current })));
  }
  private clean(i: UniversityInput): UniversityInput | null {
    const programme = txt(i.programme), faculty = txt(i.faculty), department = txt(i.department);
    for (const v of [programme, faculty, department]) if (v !== null && (v.length < 2 || v.length > 120 || /[\u0000-\u001f\u007f]/.test(v))) return null;
    const cur = i.current === true, sy = i.startYear ?? null, ey = cur ? null : i.endYear ?? null;
    if ([sy, ey].some((y) => y !== null && (!Number.isInteger(y) || y! < 1900 || y! > 2100)) || (sy !== null && ey !== null && ey < sy)) return null;
    return { institutionId: i.institutionId, programme, faculty, department, startYear: sy, endYear: ey, current: cur, visible: i.visible !== false };
  }
  add(userId: string, input: UniversityInput): Promise<Out<{ id: string }>> {
    const v = validIds(userId, input.institutionId) ? this.clean(input) : null; if (!v) return Promise.resolve(fail('INVALID_INPUT'));
    return this.tx<{ id: string }>('directory.add', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`profuni:${userId}`]);
      if (Number((await c.query(`SELECT count(*)::int AS n FROM profile_universities WHERE user_id = $1`, [userId])).rows[0]!.n) >= MAX_PER_PERSON) return fail('QUOTA_EXCEEDED');
      if (!(await c.query(`SELECT 1 FROM institutions i WHERE i.id = $1 AND ${LISTED}`, [v.institutionId])).rows.length) return fail('NOT_FOUND');
      if ((await c.query(`SELECT 1 FROM profile_universities WHERE user_id = $1 AND institution_id = $2 AND programme IS NOT DISTINCT FROM $3`, [userId, v.institutionId, v.programme])).rows.length) return fail('ALREADY_EXISTS');
      const r = await c.query(`INSERT INTO profile_universities (user_id, institution_id, programme, faculty, department, start_year, end_year, current, visible) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [userId, v.institutionId, v.programme, v.faculty, v.department, v.startYear, v.endYear, v.current, v.visible]);
      return ok({ id: asStr(r.rows[0]!.id) });
    }, fail('ALREADY_EXISTS'));
  }
  update(userId: string, id: string, input: UniversityInput): Promise<Out<{ updated: true }>> {
    const v = validIds(userId, id, input.institutionId) ? this.clean(input) : null; if (!v) return Promise.resolve(fail('INVALID_INPUT'));
    return this.tx<{ updated: true }>('directory.update', async (c) => {
      if (!(await c.query(`SELECT 1 FROM institutions i WHERE i.id = $1 AND ${LISTED}`, [v.institutionId])).rows.length) return fail('NOT_FOUND');
      const r = await c.query(`UPDATE profile_universities SET institution_id=$3, programme=$4, faculty=$5, department=$6, start_year=$7, end_year=$8, current=$9, visible=$10, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING 1`,
        [id, userId, v.institutionId, v.programme, v.faculty, v.department, v.startYear, v.endYear, v.current, v.visible]);
      return r.rows.length ? ok({ updated: true as const }) : fail('NOT_FOUND');
    }, fail('ALREADY_EXISTS'));
  }
  remove(userId: string, id: string): Promise<Out<{ removed: true }>> {
    if (!validIds(userId, id)) return Promise.resolve(fail('NOT_FOUND'));
    return this.guard('directory.remove', async () => { const r = await this.pool.query(`DELETE FROM profile_universities WHERE id = $1 AND user_id = $2 RETURNING 1`, [id, userId]); return r.rows.length ? ok({ removed: true as const }) : fail('NOT_FOUND'); });
  }
}
