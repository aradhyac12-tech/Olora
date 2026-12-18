// Controlled, repeatable import of directory records into PostgreSQL. Searching never calls a third party: everything is local.
//  - idempotent: running the same file twice changes nothing the second time (counted as "unchanged")
//  - matching, in order: same source record -> same external id (ROR, WHED, Wikidata...) -> same name in the same country -> same website host in the same country -> alias
//  - an uncertain match (similar but not equal name in the same country) is NOT guessed: it goes to directory_review for an administrator
//  - conflicts: existing values are never overwritten by a later source; only empty fields are filled. Names found elsewhere become aliases.
//  - every run is logged; every refused record is kept in directory_import_rejects with the reason
import type { DirectoryRecord } from './sources.ts';
import { hostOf, httpsUrl, norm } from './normalize.ts';
import { withTx, type SocialPool } from '../social/db.ts';
import type { PgQueryable } from '../graph/pgStore.ts';

export interface ImportCounts { seen: number; inserted: number; updated: number; unchanged: number; rejected: number; review: number }
export interface ImportResult extends ImportCounts { runId: number; status: 'completed' | 'failed' }
const NOT_UNIVERSITY = /\b(high school|primary school|elementary school|secondary school|coaching|tuition|kindergarten|preschool|nursery)\b/i;
const HIGHER_ED = /(universit|college|institut|polytechn|academy|akademi|hochschule|école|ecole|escola|universidad|universidade|università|universitet|school of|sveučilište|egyetem|yliopisto|üniversite|大学|大學|대학|جامعة|университет|институт)/i;
const CATEGORY_TYPE: Record<string, string> = { college: 'college', university: 'university' };

/** Why a record cannot be imported, or null when it is acceptable. */
export function rejectReason(r: DirectoryRecord): string | null {
  if (!r.sourceId) return 'missing source id';
  if (!r.name || r.name.length < 2 || r.name.length > 120) return 'name missing or outside 2-120 characters';
  if (!/^[A-Z]{2}$/.test(r.countryCode)) return 'country code is not two letters';
  if (NOT_UNIVERSITY.test(r.name) && !/universit|college/i.test(r.name)) return 'looks like a school or a coaching centre, not higher education';
  if (!HIGHER_ED.test(r.name) && !(r.altNames ?? []).some((a) => HIGHER_ED.test(a))) return 'name does not indicate a higher-education institution';
  return null;
}

export class DirectoryImporter {
  private readonly pool: SocialPool; private readonly trigram: Promise<boolean>;
  constructor(pool: SocialPool) {
    this.pool = pool;
    this.trigram = pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm'`).then((r) => r.rows.length > 0, () => false);
  }

  async run(source: string, licence: string, records: DirectoryRecord[], o: { batch?: number } = {}): Promise<ImportResult> {
    const run = await this.pool.query(`INSERT INTO directory_import_runs (source, licence) VALUES ($1,$2) RETURNING id`, [source, licence]);
    const runId = Number(run.rows[0]!.id), c: ImportCounts = { seen: 0, inserted: 0, updated: 0, unchanged: 0, rejected: 0, review: 0 };
    try {
      const size = Math.max(1, Math.min(1000, o.batch ?? 200));
      for (let i = 0; i < records.length; i += size) {
        await withTx<null>(this.pool, async (db) => {
          for (const r of records.slice(i, i + size)) {
            c.seen++;
            await db.query('SAVEPOINT rec');
            try {
              const out = await this.one(db, source, licence, runId, r);
              c[out]++; await db.query('RELEASE SAVEPOINT rec');
            } catch (e) {
              await db.query('ROLLBACK TO SAVEPOINT rec'); c.rejected++;
              await db.query(`INSERT INTO directory_import_rejects (run_id, reason, record) VALUES ($1,$2,$3::jsonb)`, [runId, `error: ${(e as Error).message.slice(0, 100)}`, JSON.stringify(r)]);
            }
          }
          return null as never;
        });
      }
      await this.pool.query(`UPDATE directory_import_runs SET status='completed', finished_at=now(), seen=$2, inserted=$3, updated=$4, unchanged=$5, rejected=$6, review=$7 WHERE id=$1`, [runId, c.seen, c.inserted, c.updated, c.unchanged, c.rejected, c.review]);
      return { runId, status: 'completed', ...c };
    } catch (e) {
      await this.pool.query(`UPDATE directory_import_runs SET status='failed', finished_at=now(), error=$2 WHERE id=$1`, [runId, String((e as Error).message).slice(0, 480)]);
      return { runId, status: 'failed', ...c };
    }
  }

  private async one(db: PgQueryable, source: string, licence: string, runId: number, r: DirectoryRecord): Promise<'inserted' | 'updated' | 'unchanged' | 'rejected' | 'review'> {
    const why = rejectReason(r);
    if (why) { await db.query(`INSERT INTO directory_import_rejects (run_id, reason, record) VALUES ($1,$2,$3::jsonb)`, [runId, why, JSON.stringify(r)]); return 'rejected'; }
    const nn = norm(r.name), site = httpsUrl(r.website), host = hostOf(r.website);
    // 1. the same record from the same source
    let id: string | null = (await db.query(`SELECT institution_id FROM directory_sources WHERE source = $1 AND source_id = $2`, [source, r.sourceId])).rows[0]?.institution_id as string | undefined ?? null;
    // 2. the same external identifier
    if (!id) for (const [k, v] of Object.entries(r.externalIds ?? {})) { const f = await db.query(`SELECT id FROM institutions WHERE external_ids ->> $1 = $2 LIMIT 1`, [k, v]); if (f.rows[0]) { id = String(f.rows[0].id); break; } }
    // 3. the same name in the same country, 4. the same website host in the same country, 5. a known alias in the same country
    if (!id) id = (await db.query(`SELECT id FROM institutions WHERE country = $1 AND name_norm = $2 LIMIT 1`, [r.countryCode, nn])).rows[0]?.id as string | undefined ?? null;
    if (!id && host) id = (await db.query(`SELECT id FROM institutions WHERE country = $1 AND lower(regexp_replace(coalesce(website,''), '^https://(www\\.)?([^/]+).*$', '\\2')) = $2 LIMIT 1`, [r.countryCode, host])).rows[0]?.id as string | undefined ?? null;
    if (!id) id = (await db.query(`SELECT i.id FROM institution_aliases a JOIN institutions i ON i.id = a.institution_id WHERE i.country = $1 AND a.alias_norm = $2 LIMIT 1`, [r.countryCode, nn])).rows[0]?.id as string | undefined ?? null;
    if (!id && await this.trigram) {
      const near = await db.query(`SELECT id FROM institutions WHERE country = $1 AND similarity(name_norm, $2) >= 0.85 LIMIT 3`, [r.countryCode, nn]);
      if (near.rows.length) { await db.query(`INSERT INTO directory_review (run_id, source, record, candidate_ids, reason) VALUES ($1,$2,$3::jsonb,$4::uuid[],'similar name in the same country')`, [runId, source, JSON.stringify(r), near.rows.map((x) => String(x.id))]); return 'review'; }
    }
    let outcome: 'inserted' | 'updated' | 'unchanged' = 'unchanged';
    if (!id) {
      const type = CATEGORY_TYPE[r.category ?? 'university'] ?? 'university';
      const ins = await db.query(`INSERT INTO institutions (name, type, status, country, country_name, region, city, website, category, ownership, lifecycle, name_local, name_norm, external_ids, provenance, provenance_note, active, last_synced_at)
        VALUES ($1,$2,'approved',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,'public_source',$14, $15, now()) RETURNING id`,
        [r.name, type, r.countryCode, r.countryName ?? null, r.region ?? null, r.city ?? null, site, r.category ?? null, r.ownership ?? null, r.lifecycle ?? 'active', r.nameLocal ?? null, nn, JSON.stringify(r.externalIds ?? {}), `from ${source}`, (r.lifecycle ?? 'active') === 'active']);
      id = String(ins.rows[0]!.id); outcome = 'inserted';
    } else {
      // fill gaps only; a later source never overwrites what is already there
      const up = await db.query(`UPDATE institutions SET country_name = coalesce(country_name,$2), region = coalesce(region,$3), city = coalesce(city,$4), website = coalesce(website,$5), category = coalesce(category,$6), ownership = coalesce(ownership,$7),
          name_local = coalesce(name_local,$8), external_ids = $9::jsonb || external_ids, last_synced_at = now()
        WHERE id = $1 AND (country_name IS NULL AND $2::text IS NOT NULL OR region IS NULL AND $3::text IS NOT NULL OR city IS NULL AND $4::text IS NOT NULL OR website IS NULL AND $5::text IS NOT NULL OR category IS NULL AND $6::text IS NOT NULL OR ownership IS NULL AND $7::text IS NOT NULL OR name_local IS NULL AND $8::text IS NOT NULL OR NOT (external_ids @> $9::jsonb)) RETURNING 1`,
        [id, r.countryName ?? null, r.region ?? null, r.city ?? null, site, r.category ?? null, r.ownership ?? null, r.nameLocal ?? null, JSON.stringify(r.externalIds ?? {})]);
      if (up.rows.length) outcome = 'updated'; else await db.query(`UPDATE institutions SET last_synced_at = now() WHERE id = $1`, [id]);
    }
    // names that differ become aliases (an alias already owned by another institution is skipped, never moved)
    for (const a of [r.name, r.nameLocal, ...(r.altNames ?? [])]) {
      if (!a) continue; const an = norm(a); if (an.length < 2 || an.length > 160) continue;
      const own = await db.query(`SELECT 1 FROM institutions WHERE id = $1 AND name_norm = $2`, [id, an]); if (own.rows.length) continue;
      const added = await db.query(`INSERT INTO institution_aliases (institution_id, alias, alias_norm) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1`, [id, a.slice(0, 160), an]);
      if (added.rows.length && outcome === 'unchanged') outcome = 'updated';
    }
    const src = await db.query(`INSERT INTO directory_sources (institution_id, source, source_id, licence) VALUES ($1,$2,$3,$4) ON CONFLICT (source, source_id) DO UPDATE SET last_seen = now() RETURNING (xmax = 0) AS fresh`, [id, source, r.sourceId, licence]);
    if (src.rows[0]?.fresh === true && outcome === 'unchanged') outcome = 'updated';
    return outcome;
  }
}
