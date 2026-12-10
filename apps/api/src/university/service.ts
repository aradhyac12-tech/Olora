// University Connect. Extends the existing institutions / affiliations / staff-role / audit machinery; creates no parallel trust system.
// Every method authorises for itself. Verification state changes only here, inside a transaction, under the database's own transition trigger.
import type { PgQueryable } from '../graph/pgStore.ts';
import { errFields, type Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { keyringOf, type Keyring } from './evidence.ts';
import { reportJob, listJobs, type JobRow } from './jobs.ts';
import { rotateEvidenceKeys, keyRetirementReport, requeueScanFailed, MAX_ROTATION_BATCH, type RotationResult } from './scanWorker.ts';
import { BaseService, hasRole, iso, newToken, optStr, sha256, trustAudit, validIds, verificationEvent } from '../trust/common.ts';
import { compareNames, type NameMatch } from './names.ts';
import { inspect, MAX_EVIDENCE_BYTES, MIN_EVIDENCE_BYTES, open, refusal, seal, sha256Hex, sniff, type EvidenceMime } from './evidence.ts';
import { NOT_ENDORSED, PORTAL_NOTICE, capabilityOf, type ProviderConfig } from './provider.ts';
import { eligibleTarget, canConnectThrough } from '../discovery/eligibility.ts';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const EVIDENCE_TYPES = ['student_status_certificate', 'education_certificate', 'digital_certificate', 'qr_student_document', 'signed_pdf', 'other_approved'] as const;
export const AFFILIATION_TYPES = ['current', 'former', 'graduate', 'other'] as const;
export const DEGREES = ['certificate', 'diploma', 'bachelor', 'specialist', 'master', 'doctorate', 'other'] as const;
export const REJECT_REASONS = ['not_legible', 'not_official', 'name_mismatch', 'institution_mismatch', 'expired_document', 'appears_altered', 'more_evidence_needed', 'unsupported_document', 'other'] as const;
export const SESSION_MINUTES = 60, REVIEW_VALID_MONTHS = 12, RETENTION_DAYS = 365, REJECTED_RETENTION_DAYS = 60;
export type Level = 'self_declared' | 'portal_evidence_submitted' | 'document_review_pending' | 'document_reviewed' | 'institution_confirmed' | 'rejected' | 'expired' | 'revoked';

/** The only wording used for a level. "Verified" is never used for anything below institution_confirmed, and a rejected/expired/revoked record claims nothing. */
export function levelLabel(l: Level): { label: string; badge: boolean } {
  switch (l) {
    case 'institution_confirmed': return { label: 'Institution confirmed', badge: true };
    case 'document_reviewed': return { label: 'Document reviewed by OLOra', badge: true };
    case 'portal_evidence_submitted': case 'document_review_pending': return { label: 'Evidence submitted, review pending', badge: false };
    default: return { label: 'University listed (self-declared)', badge: false };
  }
}
const DEEPEST = (l: string) => ['document_reviewed', 'institution_confirmed'].includes(l);

export interface EduInput { institutionId: string; campusId?: string | null; facultyId?: string | null; departmentId?: string | null; programmeId?: string | null; degreeType?: string | null; fieldOfStudy?: string | null;
  affiliationType: (typeof AFFILIATION_TYPES)[number]; startYear?: number | null; expectedYear?: number | null; completionYear?: number | null; }
export interface EduVisibility { showInstitution?: boolean; showFaculty?: boolean; showProgramme?: boolean; showStatus?: boolean; showYears?: boolean; showBadge?: boolean }
export interface OccInput { profession?: string | null; jobTitle?: string | null; industry?: string | null; employer?: string | null; employmentStatus: 'employed' | 'self_employed' | 'seeking' | 'retired' | 'other'; workLocation?: string | null; qualifications?: string | null;
  showOccupation?: boolean; showEmployer?: boolean; showLocation?: boolean }

export interface UniversityOptions { logger?: Logger; evidenceKey: Buffer | null; /** Versioned keys (docs/PHASE4_ENCRYPTION_KEY_ROTATION.md). When absent, evidenceKey is key version 1. */ keyring?: Keyring | null }
const normAlias = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export class UniversityService extends BaseService {
  private readonly key: Buffer | null;
  constructor(pool: SocialPool, o: UniversityOptions) { super(pool, o.logger); this.ring = o.keyring ?? (o.evidenceKey ? keyringOf(new Map([[1, o.evidenceKey]])) : null); this.key = this.ring ? this.ring.get(this.ring.current) : null; }
  private readonly ring: Keyring | null;
  get evidenceEnabled(): boolean { return this.key !== null; }

  // ================================================================== directory
  private async isAdmin(c: PgQueryable, id: string): Promise<boolean> { return (await c.query(`SELECT 1 FROM staff_roles WHERE user_id = $1 AND role = 'admin'`, [id])).rows.length > 0; }
  /** A reviewer must hold the role AND not be suspended. `admin` alone does not open evidence: the least-privilege role is required. */
  private async isReviewer(c: PgQueryable, id: string): Promise<boolean> {
    return (await c.query(`SELECT 1 FROM staff_roles WHERE user_id = $1 AND role = 'verification_reviewer' AND suspended_at IS NULL`, [id])).rows.length > 0;
  }

  async providers(userId: string): Promise<Out<Array<{ id: string; institutionId: string; institutionName: string; kind: string; portalUrl: string | null; notice: string; endorsed: boolean; disclaimer: string | null }>>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('uni.providers', async () => {
      const { rows } = await this.pool.query(`SELECT p.id, p.institution_id, i.name, p.provider_kind, p.portal_url, p.endorsed_by_institution FROM verification_providers p JOIN institutions i ON i.id = p.institution_id
        WHERE p.active AND i.status = 'approved' AND i.active AND p.evidence_submission ORDER BY i.name LIMIT 50`);
      return ok(rows.map((r) => ({ id: asStr(r.id), institutionId: asStr(r.institution_id), institutionName: asStr(r.name), kind: asStr(r.provider_kind), portalUrl: optStr(r.portal_url), notice: PORTAL_NOTICE,
        endorsed: r.endorsed_by_institution === true, disclaimer: r.endorsed_by_institution === true ? null : NOT_ENDORSED })));
    });
  }

  /** Alias-aware search ("OshSU", "ОшГУ" and "Osh State University" are one institution). Returns approved, active institutions only. */
  async searchInstitutions(userId: string, q: string): Promise<Out<Array<{ id: string; name: string; nameLocal: string | null; nameEn: string | null; city: string | null; country: string | null; provenance: string; providers: string[] }>>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    const n = normAlias(q);
    return this.guard('uni.institutions', async () => {
      const { rows } = await this.pool.query(
        `SELECT i.id, i.name, i.name_local, i.name_en, i.city, i.country, i.provenance, ARRAY(SELECT p.id FROM verification_providers p WHERE p.institution_id = i.id AND p.active) AS providers
           FROM institutions i WHERE i.status = 'approved' AND i.active AND ($1 = '' OR position($1 in lower(i.name)) > 0 OR position($1 in lower(coalesce(i.name_local,''))) > 0 OR position($1 in lower(coalesce(i.name_en,''))) > 0
             OR EXISTS (SELECT 1 FROM institution_aliases a WHERE a.institution_id = i.id AND position($1 in a.alias_norm) > 0))
          ORDER BY lower(i.name) LIMIT 25`, [n]);
      return ok(rows.map((r) => ({ id: asStr(r.id), name: asStr(r.name), nameLocal: optStr(r.name_local), nameEn: optStr(r.name_en), city: optStr(r.city), country: optStr(r.country), provenance: asStr(r.provenance), providers: r.providers as string[] })));
    });
  }

  async structure(userId: string, institutionId: string): Promise<Out<{ campuses: unknown[]; faculties: unknown[]; departments: unknown[]; programmes: unknown[] }>> {
    if (!validIds(userId, institutionId)) return fail('NOT_FOUND');
    return this.guard('uni.structure', async () => {
      const inst = await this.pool.query(`SELECT 1 FROM institutions WHERE id = $1 AND status = 'approved' AND active`, [institutionId]);
      if (!inst.rows[0]) return fail('NOT_FOUND');
      const [c, f, d, p] = await Promise.all([
        this.pool.query(`SELECT id, name, city, provenance FROM institution_campuses WHERE institution_id = $1 AND active ORDER BY lower(name) LIMIT 200`, [institutionId]),
        this.pool.query(`SELECT id, name, campus_id, provenance FROM institution_faculties WHERE institution_id = $1 AND active ORDER BY lower(name) LIMIT 300`, [institutionId]),
        this.pool.query(`SELECT d.id, d.name, d.faculty_id, d.provenance FROM institution_departments d JOIN institution_faculties f ON f.id = d.faculty_id WHERE f.institution_id = $1 AND d.active ORDER BY lower(d.name) LIMIT 1000`, [institutionId]),
        this.pool.query(`SELECT p.id, p.name, p.faculty_id, p.department_id, p.degree_type, p.provenance FROM institution_programmes p JOIN institution_faculties f ON f.id = p.faculty_id WHERE f.institution_id = $1 AND p.active ORDER BY lower(p.name) LIMIT 2000`, [institutionId])]);
      const m = (rs: { rows: Array<Record<string, unknown>> }) => rs.rows.map((r) => ({ ...r }));
      return ok({ campuses: m(c), faculties: m(f), departments: m(d), programmes: m(p) });
    });
  }

  /** Administrator-only directory maintenance. Names are matched case-insensitively, so a spelling variant cannot create a duplicate. */
  async adminDirectory(actorId: string, a:
    | { op: 'institution'; id: string; nameLocal?: string | null; nameEn?: string | null; nameRu?: string | null; country?: string | null; city?: string | null; website?: string | null; provenance?: string; provenanceNote?: string | null; active?: boolean; verifiedNow?: boolean }
    | { op: 'alias'; institutionId: string; alias: string; language?: string | null } | { op: 'campus'; institutionId: string; name: string; city?: string | null }
    | { op: 'faculty'; institutionId: string; name: string; campusId?: string | null } | { op: 'department'; facultyId: string; name: string } | { op: 'programme'; facultyId: string; name: string; departmentId?: string | null; degreeType?: string | null }): Promise<Out<{ id: string }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.tx<{ id: string }>('uni.directory', async (c) => {
      if (!(await this.isAdmin(c, actorId))) return fail('NOT_FOUND');
      let id: string;
      switch (a.op) {
        case 'institution': { const r = await c.query(`UPDATE institutions SET name_local = coalesce($2, name_local), name_en = coalesce($3, name_en), name_ru = coalesce($4, name_ru), country = coalesce($5, country), city = coalesce($6, city), website = coalesce($7, website),
            provenance = coalesce($8, provenance), provenance_note = coalesce($9, provenance_note), active = coalesce($10, active), last_verified_at = CASE WHEN $11 THEN now() ELSE last_verified_at END WHERE id = $1 RETURNING id`,
            [a.id, a.nameLocal ?? null, a.nameEn ?? null, a.nameRu ?? null, a.country ?? null, a.city ?? null, a.website ?? null, a.provenance ?? null, a.provenanceNote ?? null, a.active ?? null, a.verifiedNow === true]);
          if (!r.rows[0]) return fail('NOT_FOUND'); id = a.id; break; }
        case 'alias': { const n = normAlias(a.alias); const dup = await c.query(`SELECT institution_id FROM institution_aliases WHERE alias_norm = $1`, [n]);
          if (dup.rows[0]) return fail('ALREADY_EXISTS'); const r = await c.query(`INSERT INTO institution_aliases (institution_id, alias, alias_norm, language) VALUES ($1,$2,$3,$4) RETURNING id`, [a.institutionId, a.alias.trim(), n, a.language ?? null]); id = asStr(r.rows[0]!.id); break; }
        case 'campus': { const r = await c.query(`INSERT INTO institution_campuses (institution_id, name, city) VALUES ($1,$2,$3) RETURNING id`, [a.institutionId, a.name.trim(), a.city ?? null]); id = asStr(r.rows[0]!.id); break; }
        case 'faculty': { const r = await c.query(`INSERT INTO institution_faculties (institution_id, name, campus_id) VALUES ($1,$2,$3) RETURNING id`, [a.institutionId, a.name.trim(), a.campusId ?? null]); id = asStr(r.rows[0]!.id); break; }
        case 'department': { const r = await c.query(`INSERT INTO institution_departments (faculty_id, name) VALUES ($1,$2) RETURNING id`, [a.facultyId, a.name.trim()]); id = asStr(r.rows[0]!.id); break; }
        case 'programme': { const r = await c.query(`INSERT INTO institution_programmes (faculty_id, name, department_id, degree_type) VALUES ($1,$2,$3,$4) RETURNING id`, [a.facultyId, a.name.trim(), a.departmentId ?? null, a.degreeType ?? null]); id = asStr(r.rows[0]!.id); break; }
      }
      await trustAudit(c, `directory_${a.op}`, actorId, 'institution', 'id' in a ? a.id : 'institutionId' in a ? a.institutionId : null, {});
      return ok({ id });
    }, fail('ALREADY_EXISTS'));
  }

  // ================================================================== education and occupation (the member's own records)
  /** Authoritative hierarchy check, from the database rows, never from what the client says: Institution -> Campus, Faculty -> Department, Programme.
   *  The same rules are enforced again by the trigger wcim_education_hierarchy (0040) so no other path can store an impossible combination. */
  private async validateStructure(c: PgQueryable, e: EduInput): Promise<boolean> {
    const inst = await c.query(`SELECT 1 FROM institutions WHERE id = $1 AND status = 'approved' AND active`, [e.institutionId]);
    if (!inst.rows[0]) return false;
    if (e.campusId && !(await c.query(`SELECT 1 FROM institution_campuses WHERE id = $1 AND institution_id = $2 AND active`, [e.campusId, e.institutionId])).rows[0]) return false;
    let facultyCampus: string | null = null;
    if (e.facultyId) {
      const f = await c.query(`SELECT campus_id FROM institution_faculties WHERE id = $1 AND institution_id = $2 AND active`, [e.facultyId, e.institutionId]);
      if (!f.rows[0]) return false;
      facultyCampus = f.rows[0].campus_id === null ? null : asStr(f.rows[0].campus_id);
    }
    if (e.campusId && facultyCampus && facultyCampus !== e.campusId) return false; // the faculty is defined on another campus
    if (e.departmentId) {
      if (!e.facultyId) return false; // a department is only meaningful inside its faculty
      if (!(await c.query(`SELECT 1 FROM institution_departments WHERE id = $1 AND faculty_id = $2 AND active`, [e.departmentId, e.facultyId])).rows[0]) return false;
    }
    if (e.programmeId) {
      if (!e.facultyId) return false;
      const p = await c.query(`SELECT department_id FROM institution_programmes WHERE id = $1 AND faculty_id = $2 AND active`, [e.programmeId, e.facultyId]);
      if (!p.rows[0]) return false;
      if (p.rows[0].department_id !== null && (e.departmentId ?? null) !== asStr(p.rows[0].department_id)) return false; // the programme sits in a department that was not chosen
    }
    return true;
  }

  async addEducation(userId: string, e: EduInput): Promise<Out<{ id: string }>> {
    if (!validIds(userId, e.institutionId)) return fail('NOT_FOUND');
    return this.tx<{ id: string }>('uni.edu.add', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`edu:${userId}`]);
      if (Number((await c.query(`SELECT count(*)::int AS n FROM education_records WHERE user_id = $1`, [userId])).rows[0]!.n) >= 10) return fail('QUOTA_EXCEEDED');
      if (!(await this.validateStructure(c, e))) return fail('INVALID_INPUT');
      if (await this.duplicateEducation(c, userId, e, null)) return fail('INVALID_STATE'); // the same record twice
      const r = await c.query(`INSERT INTO education_records (user_id, institution_id, campus_id, faculty_id, department_id, programme_id, degree_type, field_of_study, affiliation_type, start_year, expected_year, completion_year)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [userId, e.institutionId, e.campusId ?? null, e.facultyId ?? null, e.departmentId ?? null, e.programmeId ?? null, e.degreeType ?? null, e.fieldOfStudy ?? null, e.affiliationType, e.startYear ?? null, e.expectedYear ?? null, e.completionYear ?? null]);
      return ok({ id: asStr(r.rows[0]!.id) });
    });
  }
  private async duplicateEducation(c: PgQueryable, userId: string, e: EduInput, exceptId: string | null): Promise<boolean> {
    return (await c.query(`SELECT 1 FROM education_records WHERE user_id = $1 AND institution_id = $2 AND campus_id IS NOT DISTINCT FROM $3 AND faculty_id IS NOT DISTINCT FROM $4 AND department_id IS NOT DISTINCT FROM $5
        AND programme_id IS NOT DISTINCT FROM $6 AND affiliation_type = $7 AND start_year IS NOT DISTINCT FROM $8 AND ($9::uuid IS NULL OR id <> $9) LIMIT 1`,
      [userId, e.institutionId, e.campusId ?? null, e.facultyId ?? null, e.departmentId ?? null, e.programmeId ?? null, e.affiliationType, e.startYear ?? null, exceptId])).rows.length > 0;
  }
  /** Edit in place. Years, degree, field and status can change at any time. Changing WHERE the person studied (institution, campus, faculty, department, programme) while
   *  evidence is under review or reviewed would silently rewrite what a reviewer looked at, so it is refused until that evidence is withdrawn: the verification history stays intact. */
  async updateEducation(userId: string, id: string, e: EduInput): Promise<Out<{ updated: true }>> {
    if (!validIds(userId, id, e.institutionId)) return fail('NOT_FOUND');
    return this.tx<{ updated: true }>('uni.edu.update', async (c) => {
      const cur = await c.query(`SELECT institution_id, campus_id, faculty_id, department_id, programme_id, verification_level FROM education_records WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
      const r = cur.rows[0]; if (!r) return fail('NOT_FOUND');
      const same = (a: unknown, b: string | null | undefined) => (a === null ? null : String(a)) === (b ?? null);
      const where = same(r.institution_id, e.institutionId) && same(r.campus_id, e.campusId) && same(r.faculty_id, e.facultyId) && same(r.department_id, e.departmentId) && same(r.programme_id, e.programmeId);
      if (!where) {
        if (['document_review_pending', 'portal_evidence_submitted', 'document_reviewed', 'institution_confirmed'].includes(asStr(r.verification_level))) return fail('INVALID_STATE');
        if (!(await this.validateStructure(c, e))) return fail('INVALID_INPUT');
      }
      if (await this.duplicateEducation(c, userId, e, id)) return fail('INVALID_STATE');
      await c.query(`UPDATE education_records SET institution_id = $3, campus_id = $4, faculty_id = $5, department_id = $6, programme_id = $7, degree_type = $8, field_of_study = $9, affiliation_type = $10, start_year = $11, expected_year = $12, completion_year = $13, updated_at = now()
        WHERE id = $1 AND user_id = $2`, [id, userId, e.institutionId, e.campusId ?? null, e.facultyId ?? null, e.departmentId ?? null, e.programmeId ?? null, e.degreeType ?? null, e.fieldOfStudy ?? null, e.affiliationType, e.startYear ?? null, e.expectedYear ?? null, e.completionYear ?? null]);
      await this.syncAffiliation(c, userId, e.institutionId); // the relation follows the status (current, graduate...)
      return ok({ updated: true as const });
    });
  }
  async setEducationVisibility(userId: string, id: string, v: EduVisibility): Promise<Out<{ updated: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ updated: true }>('uni.edu.visibility', async (c) => {
      const r = await c.query(`UPDATE education_records SET show_institution = coalesce($3, show_institution), show_faculty = coalesce($4, show_faculty), show_programme = coalesce($5, show_programme), show_status = coalesce($6, show_status),
        show_years = coalesce($7, show_years), show_badge = coalesce($8, show_badge), updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING id, show_badge`,
        [id, userId, v.showInstitution ?? null, v.showFaculty ?? null, v.showProgramme ?? null, v.showStatus ?? null, v.showYears ?? null, v.showBadge ?? null]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      await c.query(`UPDATE affiliations a SET is_visible = $2, updated_at = now() FROM education_records e WHERE e.id = $1 AND a.user_id = e.user_id AND a.institution_id = e.institution_id AND a.status = 'verified' AND a.method IN ('manual_review','admin_confirmation')`, [id, r.rows[0].show_badge === true]);
      return ok({ updated: true as const });
    });
  }
  async deleteEducation(userId: string, id: string): Promise<Out<{ deleted: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ deleted: true }>('uni.edu.delete', async (c) => {
      const e = await c.query(`SELECT institution_id FROM education_records WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
      if (!e.rows[0]) return fail('NOT_FOUND');
      // Evidence content is destroyed with the record. The review rows go with the evidence they describe; the audit trail (trust_audit_events, verification_events) has no link to it and stays.
      await c.query(`UPDATE affiliation_evidence SET status = 'withdrawn' WHERE education_record_id = $1 AND status IN ('portal_evidence_submitted','document_review_pending','document_reviewed','institution_confirmed')`, [id]);
      await c.query(`UPDATE affiliation_evidence SET blob = NULL, iv = NULL, auth_tag = NULL WHERE education_record_id = $1`, [id]);
      await this.syncAffiliation(c, userId, asStr(e.rows[0].institution_id), 'withdrawn');
      await c.query(`DELETE FROM education_records WHERE id = $1`, [id]);
      return ok({ deleted: true as const });
    });
  }
  async addOccupation(userId: string, o: OccInput): Promise<Out<{ id: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ id: string }>('uni.occ.add', async (c) => {
      if (Number((await c.query(`SELECT count(*)::int AS n FROM occupation_records WHERE user_id = $1`, [userId])).rows[0]!.n) >= 10) return fail('QUOTA_EXCEEDED');
      const r = await c.query(`INSERT INTO occupation_records (user_id, profession, job_title, industry, employer, employment_status, work_location, qualifications, show_occupation, show_employer, show_location) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [userId, o.profession ?? null, o.jobTitle ?? null, o.industry ?? null, o.employer ?? null, o.employmentStatus, o.workLocation ?? null, o.qualifications ?? null, o.showOccupation ?? false, o.showEmployer ?? false, o.showLocation ?? false]);
      return ok({ id: asStr(r.rows[0]!.id) });
    });
  }
  async deleteOccupation(userId: string, id: string): Promise<Out<{ deleted: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.guard('uni.occ.delete', async () => ((await this.pool.query(`DELETE FROM occupation_records WHERE id = $1 AND user_id = $2 RETURNING id`, [id, userId])).rows[0] ? ok({ deleted: true as const }) : fail('NOT_FOUND')));
  }

  /** The member's own view: records, current level, evidence status and next step. Never the file, never extracted text. */
  async mine(userId: string): Promise<Out<{ education: unknown[]; occupation: unknown[]; evidenceEnabled: boolean }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx('uni.mine', async (c) => {
      await this.expireDue(c, userId);
      const edu = await c.query(`SELECT e.*, i.name AS inst_name, f.name AS faculty_name, d.name AS dept_name, p.name AS prog_name FROM education_records e JOIN institutions i ON i.id = e.institution_id
        LEFT JOIN institution_faculties f ON f.id = e.faculty_id LEFT JOIN institution_departments d ON d.id = e.department_id LEFT JOIN institution_programmes p ON p.id = e.programme_id WHERE e.user_id = $1 ORDER BY e.created_at DESC LIMIT 20`, [userId]);
      const ids = edu.rows.map((r) => asStr(r.id));
      const ev = ids.length ? await c.query(`SELECT x.id, x.education_record_id, x.status, x.evidence_type, x.reason_code, x.created_at, x.decided_at, x.valid_until, x.identity_match,
          EXISTS (SELECT 1 FROM verification_appeals a WHERE a.evidence_id = x.id) AS appealed, EXISTS (SELECT 1 FROM verification_appeals a WHERE a.evidence_id = x.id AND a.status = 'open') AS appeal_open
          FROM affiliation_evidence x WHERE x.user_id = $1 AND x.education_record_id = ANY($2::uuid[]) ORDER BY x.created_at DESC LIMIT 100`, [userId, ids]) : { rows: [] as Array<Record<string, unknown>> };
      const occ = await c.query(`SELECT * FROM occupation_records WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [userId]);
      return ok({
        evidenceEnabled: this.key !== null,
        education: edu.rows.map((r) => {
          const lvl = asStr(r.verification_level) as Level, mineEv = ev.rows.filter((x) => x.education_record_id === r.id);
          return { id: asStr(r.id), institutionId: asStr(r.institution_id), institution: asStr(r.inst_name), faculty: optStr(r.faculty_name), department: optStr(r.dept_name), programme: optStr(r.prog_name), degreeType: optStr(r.degree_type), fieldOfStudy: optStr(r.field_of_study),
            affiliationType: asStr(r.affiliation_type), startYear: r.start_year ?? null, expectedYear: r.expected_year ?? null, completionYear: r.completion_year ?? null,
            level: lvl, ...levelLabel(lvl), evidenceAt: iso(r.evidence_at), expiresAt: iso(r.verification_expires_at),
            visibility: { institution: r.show_institution, faculty: r.show_faculty, programme: r.show_programme, status: r.show_status, years: r.show_years, badge: r.show_badge },
            evidence: mineEv.map((x) => ({ id: asStr(x.id), status: asStr(x.status), type: asStr(x.evidence_type), reasonCode: optStr(x.reason_code), submittedAt: iso(x.created_at), decidedAt: iso(x.decided_at), validUntil: iso(x.valid_until),
              canWithdraw: ['portal_evidence_submitted', 'document_review_pending', 'document_reviewed', 'institution_confirmed'].includes(asStr(x.status)), canAppeal: x.status === 'rejected' && x.appealed !== true, appealOpen: x.appeal_open === true })) };
        }),
        occupation: occ.rows.map((r) => ({ id: asStr(r.id), profession: optStr(r.profession), jobTitle: optStr(r.job_title), industry: optStr(r.industry), employer: optStr(r.employer), employmentStatus: asStr(r.employment_status), workLocation: optStr(r.work_location),
          qualifications: optStr(r.qualifications), verification: 'self_declared', visibility: { occupation: r.show_occupation, employer: r.show_employer, location: r.show_location } })),
      });
    });
  }

  // ================================================================== verification session and evidence
  /** Opens a session and a one-time challenge. Starting it proves nothing: it only names the account the next upload must come from. */
  async startSession(userId: string, educationRecordId: string, providerId: string): Promise<Out<{ sessionId: string; challenge: string; expiresAt: string; portalUrl: string; steps: string[]; notice: string; disclaimer: string | null; availability: string | null }>> {
    if (!validIds(userId, educationRecordId) || !/^[a-z0-9_]{3,40}$/.test(providerId)) return fail('NOT_FOUND');
    if (!this.key) return fail('DELIVERY_UNAVAILABLE' as never);
    return this.tx('uni.session.start', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`unisession:${userId}`]);
      const e = await c.query(`SELECT institution_id, verification_level FROM education_records WHERE id = $1 AND user_id = $2 FOR UPDATE`, [educationRecordId, userId]);
      const p = await c.query(`SELECT * FROM verification_providers WHERE id = $1 AND active AND evidence_submission`, [providerId]);
      if (!e.rows[0] || !p.rows[0] || e.rows[0].institution_id !== p.rows[0].institution_id) return fail('NOT_FOUND');
      if (!['self_declared', 'rejected', 'expired', 'revoked'].includes(asStr(e.rows[0].verification_level))) return fail('INVALID_STATE');
      await c.query(`UPDATE verification_sessions SET status = 'expired' WHERE user_id = $1 AND status = 'open' AND expires_at <= now()`, [userId]);
      const q = await c.query(`SELECT count(*)::int AS n FROM verification_sessions WHERE user_id = $1 AND created_at > now() - interval '24 hours'`, [userId]);
      if (Number(q.rows[0]!.n) >= 6) return fail('QUOTA_EXCEEDED');
      const open = await c.query(`SELECT 1 FROM verification_sessions WHERE education_record_id = $1 AND status = 'open'`, [educationRecordId]);
      if (open.rows[0]) return fail('ALREADY_EXISTS');
      const challenge = randomBytes(9).toString('base64url');
      const r = await c.query(`INSERT INTO verification_sessions (user_id, provider_id, education_record_id, challenge_hash, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5::int)) RETURNING id, expires_at`, [userId, providerId, educationRecordId, sha256(challenge), SESSION_MINUTES]);
      const ins = p.rows[0].instructions as { steps?: string[]; availability?: string };
      await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: asStr(r.rows[0]!.id), event: 'session_started', to: 'open', actorId: userId });
      return ok({ sessionId: asStr(r.rows[0]!.id), challenge, expiresAt: iso(r.rows[0]!.expires_at)!, portalUrl: asStr(p.rows[0].portal_url), steps: ins.steps ?? [], notice: PORTAL_NOTICE, disclaimer: p.rows[0].endorsed_by_institution === true ? null : NOT_ENDORSED, availability: ins.availability ?? null });
    }, fail('ALREADY_EXISTS'));
  }

  async cancelSession(userId: string, sessionId: string): Promise<Out<{ cancelled: true }>> {
    if (!validIds(userId, sessionId)) return fail('NOT_FOUND');
    return this.guard('uni.session.cancel', async () => ((await this.pool.query(`UPDATE verification_sessions SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'open' RETURNING id`, [sessionId, userId])).rows[0] ? ok({ cancelled: true as const }) : fail('NOT_FOUND')));
  }

  /**
   * Stores one document. Only cheap, bounded work happens here (magic bytes, structural flags, a name pre-check, hashing, encryption).
   * No OCR, no QR decoding, no rendering: those are NOT implemented, and the case always goes to a human.
   */
  async submitEvidence(userId: string, i: { sessionId: string; challenge: string; evidenceType: (typeof EVIDENCE_TYPES)[number]; contentBase64: string; nameOnDocument?: string | null }): Promise<Out<{ id: string; status: string; identityMatch: NameMatch; indicators: string[] }>> {
    if (!validIds(userId, i.sessionId)) return fail('NOT_FOUND');
    if (!this.key) return fail('DELIVERY_UNAVAILABLE' as never);
    const key = this.key;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(i.contentBase64) || i.contentBase64.length > Math.ceil(MAX_EVIDENCE_BYTES * 4 / 3) + 8) return fail('INVALID_INPUT');
    const bytes = Buffer.from(i.contentBase64, 'base64');
    if (bytes.length < MIN_EVIDENCE_BYTES || bytes.length > MAX_EVIDENCE_BYTES) return fail('INVALID_INPUT');
    const mime = sniff(bytes); if (!mime) return fail('INVALID_INPUT');
    const checks = inspect(bytes, mime); if (refusal(checks)) { this.log.warn('uni.evidence.refused', { reason: refusal(checks) }); return fail('INVALID_INPUT'); }
    return this.tx('uni.evidence.submit', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`unisession:${userId}`]);
      const s = await c.query(`SELECT id, user_id, education_record_id, provider_id, challenge_hash, status, expires_at FROM verification_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`, [i.sessionId, userId]);
      const row = s.rows[0]; if (!row) return fail('NOT_FOUND');
      if (row.status !== 'open') return fail('INVALID_STATE'); // a challenge is single-use
      if (new Date(String(row.expires_at)).getTime() <= Date.now()) { await c.query(`UPDATE verification_sessions SET status = 'expired' WHERE id = $1`, [i.sessionId]); return fail('EXPIRED'); }
      const have = Buffer.from(sha256(i.challenge)), want = Buffer.from(asStr(row.challenge_hash));
      if (have.length !== want.length || !timingSafeEqual(have, want)) return fail('CODE_INVALID');
      const day = await c.query(`SELECT count(*)::int AS n FROM affiliation_evidence WHERE user_id = $1 AND created_at > now() - interval '24 hours'`, [userId]); if (Number(day.rows[0]!.n) >= 10) return fail('QUOTA_EXCEEDED');
      const u = await c.query(`SELECT display_name FROM users WHERE id = $1`, [userId]);
      const match = compareNames(asStr(u.rows[0]!.display_name), i.nameOnDocument ?? null);
      const idRow = await c.query(`SELECT gen_random_uuid() AS id`); const evidenceId = asStr(idRow.rows[0]!.id);
      const sealed = seal(key, bytes, `${userId}:${evidenceId}`), keyVersion = this.ring!.current; // every upload starts QUARANTINED (column default + trigger); only the scan worker can clear it
      const safe = { ...checks, nameClaim: i.nameOnDocument ? 'provided' : 'missing' };
      try {
        await c.query(`INSERT INTO affiliation_evidence (id, user_id, education_record_id, session_id, provider_id, evidence_type, status, mime, byte_size, content_sha256, blob, iv, auth_tag, checks, identity_match, retention_until, key_version)
          VALUES ($1,$2,$3,$4,$5,$6,'portal_evidence_submitted',$7,$8,$9,$10,$11,$12,$13::jsonb,$14, now() + make_interval(days => $15::int), $16)`,
          [evidenceId, userId, row.education_record_id, i.sessionId, row.provider_id, i.evidenceType, mime, bytes.length, sha256Hex(bytes), sealed.blob, sealed.iv, sealed.tag, JSON.stringify(safe), match, RETENTION_DAYS, keyVersion]);
      } catch (e) { if ((e as { code?: string }).code === '23505') return fail('ALREADY_EXISTS'); throw e; }
      await c.query(`UPDATE affiliation_evidence SET status = 'document_review_pending' WHERE id = $1`, [evidenceId]);
      await c.query(`UPDATE verification_sessions SET status = 'used', used_at = now() WHERE id = $1`, [i.sessionId]);
      await c.query(`UPDATE education_records SET verification_level = 'document_review_pending', updated_at = now() WHERE id = $1`, [row.education_record_id]);
      await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: evidenceId, event: 'evidence_submitted', to: 'document_review_pending', actorId: userId });
      await trustAudit(c, 'evidence_submitted', userId, 'evidence', evidenceId, { type: i.evidenceType, mime });
      return ok({ id: evidenceId, status: 'document_review_pending', identityMatch: match, indicators: checks.indicators });
    });
  }

  /** The member withdraws their own evidence: the content is destroyed, the history stays. */
  async withdraw(userId: string, evidenceId: string): Promise<Out<{ withdrawn: true }>> {
    if (!validIds(userId, evidenceId)) return fail('NOT_FOUND');
    return this.tx('uni.evidence.withdraw', async (c) => {
      const r = await c.query(`SELECT status, education_record_id FROM affiliation_evidence WHERE id = $1 AND user_id = $2 FOR UPDATE`, [evidenceId, userId]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      if (!['portal_evidence_submitted', 'document_review_pending', 'document_reviewed', 'institution_confirmed'].includes(asStr(r.rows[0].status))) return fail('INVALID_STATE');
      await c.query(`UPDATE affiliation_evidence SET status = 'withdrawn' WHERE id = $1`, [evidenceId]);
      await this.setLevel(c, userId, asStr(r.rows[0].education_record_id), 'self_declared', null, null, 'withdrawn');
      await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: evidenceId, event: 'withdrawn', from: asStr(r.rows[0].status), to: 'withdrawn', actorId: userId });
      await c.query(`INSERT INTO evidence_access_log (evidence_id, actor_id, action) VALUES ($1,$2,'purge')`, [evidenceId, userId]);
      return ok({ withdrawn: true as const });
    });
  }

  async appeal(userId: string, evidenceId: string, note: string): Promise<Out<{ id: string }>> {
    if (!validIds(userId, evidenceId)) return fail('NOT_FOUND');
    return this.tx('uni.appeal', async (c) => {
      const r = await c.query(`SELECT status FROM affiliation_evidence WHERE id = $1 AND user_id = $2 FOR UPDATE`, [evidenceId, userId]);
      if (!r.rows[0]) return fail('NOT_FOUND'); if (r.rows[0].status !== 'rejected') return fail('INVALID_STATE');
      if ((await c.query(`SELECT 1 FROM verification_appeals WHERE evidence_id = $1`, [evidenceId])).rows[0]) return fail('ALREADY_EXISTS'); // one appeal per rejection; new evidence is the other route
      const a = await c.query(`INSERT INTO verification_appeals (evidence_id, user_id, note) VALUES ($1,$2,$3) RETURNING id`, [evidenceId, userId, note]);
      await trustAudit(c, 'evidence_appealed', userId, 'evidence', evidenceId, {});
      return ok({ id: asStr(a.rows[0]!.id) });
    }, fail('ALREADY_EXISTS'));
  }

  // ================================================================== expiry, retention and the education level
  private async setLevel(c: PgQueryable, userId: string, recordId: string, level: Level, evidenceAt: Date | null, expires: Date | null, why: string): Promise<void> {
    const r = await c.query(`UPDATE education_records SET verification_level = $3, evidence_at = $4, verification_expires_at = $5, updated_at = now() WHERE id = $1 AND user_id = $2 RETURNING institution_id, show_badge`, [recordId, userId, level, evidenceAt, expires]);
    if (!r.rows[0]) return;
    const inst = asStr(r.rows[0].institution_id);
    await this.syncAffiliation(c, userId, inst, level === 'document_reviewed' ? 'verified_review' : level === 'institution_confirmed' ? 'verified_confirmed' : level === 'expired' ? 'expired' : level === 'revoked' ? 'revoked' : 'withdrawn');
    void why;
  }
  /** The `affiliations` row is a PROJECTION of the member's education records at one institution (the education records are the source of truth).
   *  It is recomputed from all of them each time, so two records at one university cannot overwrite each other, a withdrawn record only retires the projection when no other
   *  record still qualifies, and a different affiliation method (university email, invite) at the same institution is never touched.
   *  The relation follows the record: current -> student, former and graduate -> alumni, other -> member. */
  private async syncAffiliation(c: PgQueryable, userId: string, institutionId: string, to: 'verified_review' | 'verified_confirmed' | 'expired' | 'revoked' | 'withdrawn' = 'withdrawn'): Promise<void> {
    const ours = `method IN ('manual_review','admin_confirmation')`;
    const foreign = await c.query(`SELECT 1 FROM affiliations WHERE user_id = $1 AND institution_id = $2 AND status IN ('pending','verified') AND method NOT IN ('manual_review','admin_confirmation') LIMIT 1`, [userId, institutionId]);
    if (foreign.rows[0]) return;
    const best = (await c.query(`SELECT verification_level, affiliation_type, show_badge, verification_expires_at FROM education_records
        WHERE user_id = $1 AND institution_id = $2 AND verification_level IN ('document_reviewed','institution_confirmed') AND (verification_expires_at IS NULL OR verification_expires_at > now())
        ORDER BY (verification_level = 'institution_confirmed') DESC, verification_expires_at DESC NULLS LAST, created_at LIMIT 1`, [userId, institutionId])).rows[0];
    if (!best) { // nothing qualifies any more: retire our projection with the most accurate status
      await c.query(`UPDATE affiliations SET status = $3, is_visible = false, updated_at = now() WHERE user_id = $1 AND institution_id = $2 AND status = 'verified' AND ${ours}`, [userId, institutionId, to === 'expired' ? 'expired' : to === 'revoked' ? 'revoked' : 'withdrawn']);
      return;
    }
    const method = best.verification_level === 'institution_confirmed' ? 'admin_confirmation' : 'manual_review';
    const relation = best.affiliation_type === 'current' ? 'student' : best.affiliation_type === 'other' ? 'member' : 'alumni';
    const expires = best.verification_expires_at ? new Date(String(best.verification_expires_at)) : new Date(Date.now() + 365 * 86_400_000);
    const same = await c.query(`UPDATE affiliations SET is_visible = $5, expires_at = $6, updated_at = now() WHERE user_id = $1 AND institution_id = $2 AND status = 'verified' AND method = $3 AND relation = $4 RETURNING id`, [userId, institutionId, method, relation, best.show_badge === true, expires]);
    if (same.rows[0]) return;
    await c.query(`UPDATE affiliations SET status = 'withdrawn', is_visible = false, updated_at = now() WHERE user_id = $1 AND institution_id = $2 AND status IN ('pending','verified') AND ${ours}`, [userId, institutionId]);
    await c.query(`INSERT INTO affiliations (user_id, institution_id, relation, method, status, is_visible, verified_at, expires_at) VALUES ($1,$2,$3,$4,'verified',$5, now(), $6)`, [userId, institutionId, relation, method, best.show_badge === true, expires]);
  }
  /** Expires overdue verifications (for one member, or all when userId is null) and destroys content past its retention date. Run on read for the member and by the operator sweep. */
  async expireDue(c: PgQueryable, userId: string | null): Promise<{ expired: number; purged: number }> {
    const due = await c.query(`UPDATE affiliation_evidence x SET status = 'expired' WHERE x.status IN ('document_reviewed','institution_confirmed') AND x.valid_until <= now() AND ($1::uuid IS NULL OR x.user_id = $1) RETURNING x.id, x.user_id, x.education_record_id`, [userId]);
    for (const r of due.rows) { await this.setLevel(c, asStr(r.user_id), asStr(r.education_record_id), 'expired', null, null, 'expired'); await verificationEvent(c, { userId: asStr(r.user_id), dimension: 'affiliation', subjectId: asStr(r.id), event: 'expired', to: 'expired', actorId: null }); }
    const purged = await c.query(`UPDATE affiliation_evidence SET blob = NULL, iv = NULL, auth_tag = NULL WHERE blob IS NOT NULL AND retention_until <= now() AND status IN ('rejected','expired','revoked','withdrawn','document_reviewed','institution_confirmed') AND NOT retention_hold AND NOT EXISTS (SELECT 1 FROM verification_appeals a WHERE a.evidence_id = affiliation_evidence.id AND a.status = 'open') AND ($1::uuid IS NULL OR user_id = $1) RETURNING id`, [userId]);
    if (purged.rows.length) { // outstanding download grants die with the content, and every purge is on the access log
      const ids = purged.rows.map((r) => asStr(r.id));
      await c.query(`UPDATE evidence_download_grants SET used_at = now() WHERE used_at IS NULL AND evidence_id = ANY($1::uuid[])`, [ids]);
      await c.query(`INSERT INTO evidence_access_log (evidence_id, actor_id, action) SELECT unnest($1::uuid[]), NULL, 'purge'`, [ids]);
    }
    return { expired: due.rows.length, purged: purged.rows.length };
  }
  async sweep(): Promise<Out<{ expired: number; purged: number; stuck: number }>> {
    const r = await this.tx('uni.sweep', async (c) => {
      const r = await this.expireDue(c, null);
      const stuck = Number((await c.query(`SELECT count(*)::int AS n FROM affiliation_evidence WHERE status = 'document_review_pending' AND scan_status = 'clean' AND created_at < now() - interval '7 days'`)).rows[0]!.n);
      if (stuck > 0) this.log.warn('uni.review.stuck', { count: stuck });
      await c.query(`UPDATE verification_sessions SET status = 'expired' WHERE status = 'open' AND expires_at <= now()`);
      return ok({ ...r, stuck });
    });
    // The outcome is ALWAYS recorded, so "did retention run, and did it work?" has an answer (see jobStatus).
    try { await reportJob(this.pool, 'university_retention', 3600, r.ok ? { ok: true, processed: r.value.expired + r.value.purged, succeeded: r.value.expired + r.value.purged, details: { expired: r.value.expired, purged: r.value.purged, stuckReviews: r.value.stuck } } : { ok: false, errorCode: r.code }); }
    catch (e) { this.log.error('uni.sweep.report_failed', errFields(e)); }
    return r;
  }

  /** Operational view for administrators: job freshness, scanner state, quarantine backlog. Counts only; no evidence, names or files. */
  async jobStatus(actorId: string): Promise<Out<{ jobs: JobRow[]; quarantine: { quarantined: number; scanning: number; staleOver1h: number; retryBacklog: number; scanFailed: number; clean: number; rejected: number }; keyVersions: Array<{ version: number; count: number }> }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('uni.jobs', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      const q = (await this.pool.query(`SELECT count(*) FILTER (WHERE scan_status='quarantined')::int AS quarantined, count(*) FILTER (WHERE scan_status='scanning')::int AS scanning,
          count(*) FILTER (WHERE scan_status='quarantined' AND blob IS NOT NULL AND created_at < now() - interval '1 hour')::int AS stale, count(*) FILTER (WHERE scan_status='quarantined' AND scan_attempts > 0)::int AS retry,
          count(*) FILTER (WHERE scan_status='scan_failed')::int AS failed, count(*) FILTER (WHERE scan_status='clean')::int AS clean, count(*) FILTER (WHERE scan_status='rejected')::int AS rejected FROM affiliation_evidence`)).rows[0]!;
      const kv = await this.pool.query(`SELECT key_version, count(*)::int AS n FROM affiliation_evidence WHERE blob IS NOT NULL GROUP BY 1 ORDER BY 1`);
      return ok({ jobs: await listJobs(this.pool), quarantine: { quarantined: Number(q.quarantined), scanning: Number(q.scanning), staleOver1h: Number(q.stale), retryBacklog: Number(q.retry), scanFailed: Number(q.failed), clean: Number(q.clean), rejected: Number(q.rejected) },
        keyVersions: kv.rows.map((r) => ({ version: Number(r.key_version), count: Number(r.n) })) });
    });
  }

  /** Administrator-triggered key rotation: one bounded batch per call. Needs the `admin` role (anyone else gets NOT_FOUND), an explicit confirmation, and a configured keyring with a newer
   *  version than some stored file. Keys never leave the server and are never accepted from a request. Not scheduled anywhere; old keys are never removed by this. */
  async rekey(actorId: string, input: { limit?: number; confirm: boolean }): Promise<Out<RotationResult & { retirement: Awaited<ReturnType<typeof keyRetirementReport>> }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('uni.rekey', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      if (input.confirm !== true) return fail('INVALID_INPUT');
      if (!this.ring) return fail('NOT_ELIGIBLE');
      const limit = Math.max(1, Math.min(MAX_ROTATION_BATCH, Math.floor(input.limit ?? 50)));
      await trustAudit(this.pool as never, 'evidence_rekey_started', actorId, 'evidence', null, { limit, currentVersion: this.ring.current });
      const r = await rotateEvidenceKeys(this.pool, this.ring, this.log, limit, actorId);
      await trustAudit(this.pool as never, 'evidence_rekey_finished', actorId, 'evidence', null, { rotated: r.rotated, failed: r.failed, remaining: r.remaining, currentVersion: r.currentVersion });
      return ok({ ...r, retirement: await keyRetirementReport(this.pool, this.ring) });
    });
  }

  /** Administrator recovery for a file whose scan permanently failed (e.g. after the scanner was repaired): back to quarantine with attempts reset. Never marks anything clean. */
  async requeueScan(actorId: string, evidenceId: string): Promise<Out<{ requeued: true }>> {
    if (!validIds(actorId, evidenceId)) return fail('NOT_FOUND');
    return this.guard('uni.requeue', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      if (!(await requeueScanFailed(this.pool, evidenceId))) return fail('INVALID_STATE');
      await trustAudit(this.pool as never, 'evidence_scan_requeued', actorId, 'evidence', evidenceId, {});
      return ok({ requeued: true as const });
    });
  }

  /** Read-only: which key versions are still needed, and which may be retired from the environment. Counts only. */
  async keyStatus(actorId: string): Promise<Out<Awaited<ReturnType<typeof keyRetirementReport>>>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('uni.keystatus', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      if (!this.ring) return fail('NOT_ELIGIBLE');
      return ok(await keyRetirementReport(this.pool, this.ring));
    });
  }

  // ================================================================== reviewers
  async queue(actorId: string, cursor: number | null = null): Promise<Out<{ cases: unknown[]; next: string | null }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('uni.queue', async () => {
      if (!(await this.isReviewer(this.pool, actorId))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`SELECT x.id, x.created_at, x.evidence_type, x.identity_match, x.assigned_to, x.checks, i.name AS inst, x.user_id,
          (SELECT count(*)::int FROM verification_appeals a WHERE a.evidence_id = x.id AND a.status = 'open') AS appeals
          FROM affiliation_evidence x JOIN education_records e ON e.id = x.education_record_id JOIN institutions i ON i.id = e.institution_id
         WHERE x.scan_status = 'clean' AND (x.status = 'document_review_pending' OR EXISTS (SELECT 1 FROM verification_appeals a WHERE a.evidence_id = x.id AND a.status = 'open'))
           AND x.user_id <> $1 AND (x.assigned_to IS NULL OR x.assigned_to = $1) AND ($2::bigint IS NULL OR extract(epoch from x.created_at)::bigint > $2)
         ORDER BY x.created_at, x.id LIMIT 26`, [actorId, cursor]);
      const page = rows.slice(0, 25);
      return ok({ cases: page.map((r) => ({ id: asStr(r.id), institution: asStr(r.inst), evidenceType: asStr(r.evidence_type), submittedAt: iso(r.created_at), identityMatch: asStr(r.identity_match), assignedToMe: r.assigned_to === actorId,
        indicators: ((r.checks as { indicators?: string[] }).indicators ?? []).slice(0, 12), appealOpen: Number(r.appeals) > 0 })), next: rows.length > 25 ? String(Math.floor(new Date(String(page[page.length - 1]!.created_at)).getTime() / 1000)) : null });
    });
  }

  private async loadCase(c: PgQueryable, actorId: string, id: string, lock = false) {
    if (!(await this.isReviewer(c, actorId))) return null;
    const r = await c.query(`SELECT x.*, u.display_name, e.institution_id, e.affiliation_type, e.field_of_study, i.name AS inst FROM affiliation_evidence x JOIN users u ON u.id = x.user_id JOIN education_records e ON e.id = x.education_record_id
      JOIN institutions i ON i.id = e.institution_id WHERE x.id = $1 ${lock ? 'FOR UPDATE OF x' : ''}`, [id]);
    const row = r.rows[0]; if (!row || row.user_id === actorId) return null; // one answer for "no such case", "not yours" and "your own"
    return row;
  }

  async openCase(actorId: string, id: string): Promise<Out<Record<string, unknown>>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx('uni.case', async (c) => {
      const x = await this.loadCase(c, actorId, id); if (!x || x.scan_status !== 'clean') return fail('NOT_FOUND');
      await c.query(`INSERT INTO evidence_access_log (evidence_id, actor_id, action) VALUES ($1,$2,'view_case')`, [id, actorId]);
      const history = await c.query(`SELECT decision, reason_code, to_status, created_at, reviewer_id FROM verification_reviews WHERE evidence_id = $1 ORDER BY id LIMIT 50`, [id]);
      const appeal = await c.query(`SELECT id, note, status, created_at FROM verification_appeals WHERE evidence_id = $1 ORDER BY created_at LIMIT 5`, [id]);
      return ok({ id, status: asStr(x.status), institution: asStr(x.inst), accountName: asStr(x.display_name), evidenceType: asStr(x.evidence_type), mime: asStr(x.mime), size: x.byte_size, submittedAt: iso(x.created_at), identityMatch: asStr(x.identity_match),
        checks: x.checks, independentVerification: asStr(x.independent_verification), contentAvailable: x.blob !== null && x.scan_status === 'clean', assignedToMe: x.assigned_to === actorId, assignedElsewhere: x.assigned_to !== null && x.assigned_to !== actorId,
        history: history.rows.map((h) => ({ decision: asStr(h.decision), reasonCode: optStr(h.reason_code), to: optStr(h.to_status), at: iso(h.created_at), byYou: h.reviewer_id === actorId })), appeals: appeal.rows.map((a) => ({ id: asStr(a.id), note: asStr(a.note), status: asStr(a.status), at: iso(a.created_at) })) });
    });
  }
  async assign(actorId: string, id: string): Promise<Out<{ assigned: true }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx('uni.assign', async (c) => {
      const x = await this.loadCase(c, actorId, id, true); if (!x || !['document_review_pending', 'rejected'].includes(asStr(x.status))) return fail('NOT_FOUND');
      if (x.assigned_to && x.assigned_to !== actorId) return fail('INVALID_STATE');
      await c.query(`UPDATE affiliation_evidence SET assigned_to = $2 WHERE id = $1`, [id, actorId]);
      await c.query(`INSERT INTO verification_reviews (evidence_id, reviewer_id, decision, from_status, to_status) VALUES ($1,$2,'assign',$3,$3)`, [id, actorId, asStr(x.status)]);
      return ok({ assigned: true as const });
    });
  }
  /** A short-lived grant, bound to this reviewer and this file. The download call also needs the reviewer's session. */
  async grant(actorId: string, id: string): Promise<Out<{ grant: string; expiresAt: string }>> {
    if (!validIds(actorId, id) || !this.key) return fail('NOT_FOUND');
    return this.tx('uni.grant', async (c) => {
      const x = await this.loadCase(c, actorId, id); if (!x || x.blob === null || x.scan_status !== 'clean') return fail('NOT_FOUND'); // not scanned clean = does not exist, for a reviewer
      if (x.assigned_to !== null && x.assigned_to !== actorId) return fail('NOT_FOUND');
      const token = randomBytes(32).toString('base64url'), expires = new Date(Date.now() + 120_000);
      await c.query(`INSERT INTO evidence_download_grants (grant_hash, evidence_id, actor_id, expires_at) VALUES ($1,$2,$3,$4)`, [createHash('sha256').update(token).digest(), id, actorId, expires]);
      return ok({ grant: token, expiresAt: expires.toISOString() });
    });
  }
  async download(actorId: string, id: string, grant: string): Promise<Out<{ mime: string; contentBase64: string }>> {
    if (!validIds(actorId, id) || !this.key) return fail('NOT_FOUND');
    if (!/^[A-Za-z0-9_-]{43}$/.test(grant)) return fail('EXPIRED');
    return this.tx('uni.download', async (c) => {
      // single use: ONE atomic UPDATE consumes the grant; of two concurrent downloads exactly one gets the row
      const used = await c.query(`UPDATE evidence_download_grants SET used_at = now() WHERE grant_hash = $1 AND evidence_id = $2 AND actor_id = $3 AND used_at IS NULL AND expires_at > now() AND EXISTS (SELECT 1 FROM affiliation_evidence z WHERE z.id = $2 AND z.scan_status = 'clean' AND z.blob IS NOT NULL) RETURNING 1`, [createHash('sha256').update(grant).digest(), id, actorId]);
      if (used.rows.length === 0) return fail('EXPIRED');
      const x = await this.loadCase(c, actorId, id); if (!x || x.blob === null) return fail('NOT_FOUND');
      const k = this.ring!.get(Number(x.key_version)); if (!k) return fail('INTERNAL'); // a version missing from the keyring is an operator error, never a silent success
      if (x.scan_status !== 'clean') return fail('NOT_FOUND');
      const bytes = open(k, { blob: x.blob as Buffer, iv: x.iv as Buffer, tag: x.auth_tag as Buffer }, `${asStr(x.user_id)}:${id}`);
      await c.query(`INSERT INTO evidence_access_log (evidence_id, actor_id, action) VALUES ($1,$2,'download')`, [id, actorId]);
      return ok({ mime: asStr(x.mime), contentBase64: bytes.toString('base64') });
    });
  }

  /** Records one decision. Reasons and justifications are mandatory where the consequence is large; nothing a reviewer does can rewrite an earlier row. */
  async decide(actorId: string, id: string, d: { decision: 'mark_reviewed' | 'confirm_institution' | 'reject' | 'request_more' | 'revoke'; reasonCode?: string; justification?: string; documentName?: string; validUntil?: string;
    independentVerification?: 'digital_signature' | 'issuer_verification_link' | 'institution_assertion'; issuer?: string; evidenceReference?: string; verificationSource?: 'issuer_website' | 'signature_validation' | 'institution_statement'; signatureResult?: 'not_applicable' | 'valid' }): Promise<Out<{ status: string; identityMatch: NameMatch }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx('uni.decide', async (c) => {
      const x = await this.loadCase(c, actorId, id, true); if (!x) return fail('NOT_FOUND');
      if (x.assigned_to !== null && x.assigned_to !== actorId) return fail('NOT_FOUND');
      if (x.scan_status !== 'clean' && d.decision !== 'revoke') return fail('NOT_FOUND'); // a reviewer cannot act on evidence the scanner has not cleared
      const from = asStr(x.status), userId = asStr(x.user_id), recordId = asStr(x.education_record_id), just = d.justification?.trim() || null;
      let to: string, basis = asStr(x.identity_basis), proof: { issuer: string; ref: string; source: string; sig: string } | null = null, match = asStr(x.identity_match) as NameMatch, reason: string | null = null, valid: Date | null = null, independent = asStr(x.independent_verification);
      const prior = await c.query(`SELECT reviewer_id FROM verification_reviews WHERE evidence_id = $1 AND decision IN ('mark_reviewed','confirm_institution') ORDER BY id DESC LIMIT 1`, [id]);
      if (d.decision === 'mark_reviewed' || d.decision === 'confirm_institution') {
        // two independent reviewers: the first marks it reviewed, a DIFFERENT second one confirms the institution. Nobody confirms straight from the queue.
        if (d.decision === 'mark_reviewed' ? from !== 'document_review_pending' : from !== 'document_reviewed') return fail('INVALID_STATE');
        if (from === 'document_reviewed' && (prior.rows[0]?.reviewer_id === actorId || x.first_reviewer_id === actorId)) return fail('CONFLICT_OF_INTEREST'); // upgrading someone's decision needs a second person
        // identity binding: a verified OLOra identity if there is one, never just the editable display name for anything above document_reviewed
        const vi = await c.query(`SELECT verified_name FROM identity_checks WHERE user_id = $1 AND status = 'verified' AND expires_at > now() ORDER BY verified_at DESC LIMIT 1`, [userId]);
        basis = vi.rows[0]?.verified_name ? 'verified_identity' : 'display_name';
        match = compareNames(asStr(vi.rows[0]?.verified_name ?? x.display_name), d.documentName ?? null);
        if (match === 'mismatch' || match === 'unknown') return fail('NOT_ELIGIBLE'); // identity is not established: reject or ask for more instead
        if (match === 'ambiguous' && (just?.length ?? 0) < 10) return fail('INVALID_INPUT');
        const months = new Date(); months.setMonth(months.getMonth() + REVIEW_VALID_MONTHS);
        valid = d.validUntil ? new Date(d.validUntil) : months; if (Number.isNaN(valid.getTime()) || valid.getTime() <= Date.now() || valid.getTime() > months.getTime()) return fail('INVALID_INPUT');
        if (d.decision === 'confirm_institution') {
          if (!d.independentVerification || !just || just.length < 10 || match !== 'match') return fail('INVALID_INPUT'); // no justification, no independent proof, or an uncertain name: refused
          if (basis !== 'verified_identity') return fail('NOT_ELIGIBLE'); // the account has no verified identity: the document can be reviewed, never confirmed
          const pr = await c.query(`SELECT issuer_verifiable, signed_assertion_supported FROM verification_providers WHERE id = $1`, [asStr(x.provider_id)]);
          const cap = capabilityOf({ issuerVerifiable: pr.rows[0]?.issuer_verifiable === true, signedAssertionSupported: pr.rows[0]?.signed_assertion_supported === true });
          if (!cap.independentMethods.includes(d.independentVerification)) return fail('NOT_ELIGIBLE'); // this provider has no such channel
          if (d.independentVerification === 'digital_signature' && (d.signatureResult !== 'valid' || (x.checks as { pdf?: { hasDigitalSignature?: boolean } }).pdf?.hasDigitalSignature !== true)) return fail('NOT_ELIGIBLE'); // no signature present, or none validated
          if (!d.issuer || d.issuer.trim().length < 2 || !d.evidenceReference || d.evidenceReference.trim().length < 3 || !d.verificationSource) return fail('INVALID_INPUT');
          proof = { issuer: d.issuer.trim(), ref: d.evidenceReference.trim(), source: d.verificationSource, sig: d.signatureResult ?? 'not_applicable' };
          independent = d.independentVerification; to = 'institution_confirmed';
        } else to = 'document_reviewed';
      } else if (d.decision === 'reject' || d.decision === 'request_more') {
        if (!['document_review_pending'].includes(from)) return fail('INVALID_STATE');
        reason = d.decision === 'request_more' ? 'more_evidence_needed' : (d.reasonCode ?? ''); if (!(REJECT_REASONS as readonly string[]).includes(reason)) return fail('INVALID_INPUT');
        to = 'rejected';
      } else {
        if (!['document_reviewed', 'institution_confirmed'].includes(from) || (just?.length ?? 0) < 10) return fail(from === 'document_reviewed' || from === 'institution_confirmed' ? 'INVALID_INPUT' : 'INVALID_STATE');
        reason = d.reasonCode && (REJECT_REASONS as readonly string[]).includes(d.reasonCode) ? d.reasonCode : 'other'; to = 'revoked';
      }
      await c.query(`UPDATE affiliation_evidence SET status = $2, identity_match = $3, independent_verification = $4, valid_until = $5, reviewer_id = $6, decided_at = now(), reason_code = $7, assigned_to = NULL,
          identity_basis = $9, first_reviewer_id = CASE WHEN $2 = 'document_reviewed' THEN $6::uuid ELSE first_reviewer_id END,
          issuer = $10, evidence_reference = $11, verification_source = $12, signature_result = $13, confirmed_at = CASE WHEN $2 = 'institution_confirmed' THEN now() ELSE confirmed_at END,
          retention_until = now() + make_interval(days => $8::int) WHERE id = $1`, [id, to, match, independent, valid, actorId, reason, to === 'rejected' ? REJECTED_RETENTION_DAYS : RETENTION_DAYS, basis, proof?.issuer ?? null, proof?.ref ?? null, proof?.source ?? null, proof?.sig ?? null]);
      await c.query(`INSERT INTO verification_reviews (evidence_id, reviewer_id, decision, from_status, to_status, reason_code, justification) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, actorId, d.decision, from, to, reason, just]);
      await c.query(`INSERT INTO evidence_access_log (evidence_id, actor_id, action) VALUES ($1,$2,'decision')`, [id, actorId]);
      const level = to as Level;
      await this.setLevel(c, userId, recordId, level, DEEPEST(to) ? new Date() : null, DEEPEST(to) ? valid : null, to);
      await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: id, event: d.decision, from, to, actorId, reason });
      await trustAudit(c, `evidence_${d.decision}`, actorId, 'evidence', id, { to });
      return ok({ status: to, identityMatch: match });
    });
  }

  /** An appeal is decided by someone other than whoever rejected. Upholding returns the case to the queue; the original rejection stays in the history. */
  async decideAppeal(actorId: string, appealId: string, d: { uphold: boolean; justification: string }): Promise<Out<{ status: string }>> {
    if (!validIds(actorId, appealId)) return fail('NOT_FOUND');
    return this.tx('uni.appeal.decide', async (c) => {
      if (!(await this.isReviewer(c, actorId))) return fail('NOT_FOUND');
      const a = await c.query(`SELECT a.id, a.evidence_id, a.status, a.user_id FROM verification_appeals a WHERE a.id = $1 FOR UPDATE`, [appealId]);
      if (!a.rows[0] || a.rows[0].status !== 'open' || a.rows[0].user_id === actorId) return fail('NOT_FOUND');
      const ev = await c.query(`SELECT status, reviewer_id, education_record_id, user_id FROM affiliation_evidence WHERE id = $1 FOR UPDATE`, [a.rows[0].evidence_id]);
      if (!ev.rows[0] || ev.rows[0].status !== 'rejected') return fail('INVALID_STATE');
      if (ev.rows[0].reviewer_id === actorId) return fail('CONFLICT_OF_INTEREST');
      await c.query(`UPDATE verification_appeals SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [appealId, d.uphold ? 'upheld' : 'denied', actorId]);
      if (d.uphold) { await c.query(`UPDATE affiliation_evidence SET status = 'document_review_pending', reason_code = NULL, reviewer_id = NULL, decided_at = NULL, retention_until = now() + make_interval(days => $2::int) WHERE id = $1`, [a.rows[0].evidence_id, RETENTION_DAYS]);
        await c.query(`UPDATE education_records SET verification_level = 'document_review_pending', updated_at = now() WHERE id = $1`, [ev.rows[0].education_record_id]); }
      await c.query(`INSERT INTO verification_reviews (evidence_id, reviewer_id, decision, from_status, to_status, justification) VALUES ($1,$2,$3,'rejected',$4,$5)`, [a.rows[0].evidence_id, actorId, d.uphold ? 'appeal_upheld' : 'appeal_denied', d.uphold ? 'document_review_pending' : 'rejected', d.justification]);
      await trustAudit(c, d.uphold ? 'appeal_upheld' : 'appeal_denied', actorId, 'evidence', asStr(a.rows[0].evidence_id), {});
      return ok({ status: d.uphold ? 'upheld' : 'denied' });
    });
  }

  /** Unusual reviewer activity: decisions or downloads far above the norm in the last day. For an operator, never shown to members. */
  async reviewerActivity(actorId: string): Promise<Out<Array<{ reviewerId: string; downloads: number; decisions: number; flagged: boolean }>>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('uni.activity', async () => {
      if (!(await this.isAdmin(this.pool, actorId))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`SELECT actor_id, count(*) FILTER (WHERE action = 'download')::int AS dl, count(*) FILTER (WHERE action = 'decision')::int AS dec FROM evidence_access_log WHERE created_at > now() - interval '24 hours' AND actor_id IS NOT NULL GROUP BY actor_id ORDER BY dl DESC LIMIT 50`);
      return ok(rows.map((r) => ({ reviewerId: asStr(r.actor_id), downloads: Number(r.dl), decisions: Number(r.dec), flagged: Number(r.dl) > 30 || Number(r.dec) > 60 })));
    });
  }
  async setReviewerSuspended(actorId: string, reviewerId: string, suspended: boolean): Promise<Out<{ suspended: boolean }>> {
    if (!validIds(actorId, reviewerId)) return fail('NOT_FOUND');
    return this.tx('uni.reviewer.suspend', async (c) => {
      if (!(await this.isAdmin(c, actorId))) return fail('NOT_FOUND');
      const r = await c.query(`UPDATE staff_roles SET suspended_at = CASE WHEN $2 THEN coalesce(suspended_at, now()) ELSE NULL END WHERE user_id = $1 AND role = 'verification_reviewer' RETURNING user_id`, [reviewerId, suspended]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      if (suspended) await c.query(`UPDATE affiliation_evidence SET assigned_to = NULL WHERE assigned_to = $1`, [reviewerId]);
      await trustAudit(c, suspended ? 'reviewer_suspended' : 'reviewer_reinstated', actorId, 'user', reviewerId, {});
      return ok({ suspended });
    });
  }

  // ================================================================== what other people may see, and finding people by education
  /**
   * Another member's education, only as far as they chose to show it, only to someone they are connected to, never across a block or a restriction.
   * Hidden fields are absent from the answer, not nulled, and cannot be inferred from it.
   */
  async viewOf(viewerId: string, username: string): Promise<Out<{ education: unknown[]; occupation: unknown[] }>> {
    if (!validIds(viewerId)) return fail('NOT_FOUND');
    return this.guard('uni.view', async () => {
      const t = await this.pool.query(`SELECT u.id FROM users u WHERE u.username = $1 AND u.account_status = 'active' AND u.id <> $2 AND NOT wcim_users_blocked(u.id, $2) AND NOT wcim_has_restriction(u.id, ARRAY['restrict_profile','suspend_temporary','suspend_permanent'])`, [username, viewerId]);
      if (!t.rows[0]) return fail('NOT_FOUND');
      const target = asStr(t.rows[0].id);
      const linked = await this.pool.query(`SELECT 1 FROM wcim_trusted_relationships WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1) LIMIT 1`, [viewerId, target]);
      if (!linked.rows[0]) return ok({ education: [], occupation: [] }); // strangers learn nothing, not even that something is hidden
      return ok(await this.shown(target));
    });
  }
  private async shown(target: string): Promise<{ education: unknown[]; occupation: unknown[] }> {
    const e = await this.pool.query(`SELECT e.*, i.name AS inst, f.name AS faculty, p.name AS prog FROM education_records e JOIN institutions i ON i.id = e.institution_id AND i.status = 'approved' LEFT JOIN institution_faculties f ON f.id = e.faculty_id LEFT JOIN institution_programmes p ON p.id = e.programme_id
      WHERE e.user_id = $1 AND e.show_institution ORDER BY e.created_at LIMIT 10`, [target]);
    const o = await this.pool.query(`SELECT * FROM occupation_records WHERE user_id = $1 AND show_occupation ORDER BY created_at LIMIT 10`, [target]);
    return {
      education: e.rows.map((r) => { const lvl = asStr(r.verification_level) as Level, fresh = r.verification_expires_at === null || new Date(String(r.verification_expires_at)).getTime() > Date.now(), l = levelLabel(fresh ? lvl : 'expired');
        return { institution: asStr(r.inst), ...(r.show_faculty && r.faculty ? { faculty: asStr(r.faculty) } : {}), ...(r.show_programme && r.prog ? { programme: asStr(r.prog) } : {}), ...(r.show_status ? { status: asStr(r.affiliation_type) } : {}),
          ...(r.show_years ? { startYear: r.start_year, completionYear: r.completion_year } : {}), ...(r.show_badge ? { evidence: l.label, evidenceLevel: l.badge ? lvl : 'self_declared' } : {}) }; }),
      occupation: o.rows.map((r) => ({ ...(r.profession ? { profession: asStr(r.profession) } : {}), ...(r.job_title ? { jobTitle: asStr(r.job_title) } : {}), ...(r.industry ? { industry: asStr(r.industry) } : {}), ...(r.show_employer && r.employer ? { employer: asStr(r.employer) } : {}),
        ...(r.show_location && r.work_location ? { location: asStr(r.work_location) } : {}), claim: 'self-declared' })) };
  }

  async search(viewerId: string, f: { institutionId?: string; facultyId?: string; departmentId?: string; programmeId?: string; occupation?: string; offset?: number }): Promise<Out<{ people: unknown[]; next: number | null }>> {
    if (!validIds(viewerId) || [f.institutionId, f.facultyId, f.departmentId, f.programmeId].some((v) => v !== undefined && !validIds(v))) return fail('INVALID_INPUT');
    if (!f.institutionId && !f.facultyId && !f.departmentId && !f.programmeId && !f.occupation) return fail('INVALID_INPUT');
    const off = Math.max(0, Math.min(f.offset ?? 0, 500));
    return this.guard('uni.search', async () => {
      // A filter only matches a field its owner chose to show: asking for a faculty requires show_faculty, a programme requires show_programme, and so on.
      const { rows } = await this.pool.query(
        `WITH mine AS (SELECT institution_id, faculty_id, programme_id FROM education_records WHERE user_id = $1),
         r AS (SELECT u.id, u.display_name, u.username, u.avatar_url, u.show_mutual_connections,
           bool_or(e.show_institution AND EXISTS (SELECT 1 FROM mine m WHERE m.institution_id = e.institution_id)) AS s_inst,
           bool_or(e.show_faculty AND e.faculty_id IS NOT NULL AND EXISTS (SELECT 1 FROM mine m WHERE m.faculty_id = e.faculty_id)) AS s_fac,
           bool_or(e.show_programme AND e.programme_id IS NOT NULL AND EXISTS (SELECT 1 FROM mine m WHERE m.programme_id = e.programme_id)) AS s_prog,
           (SELECT count(*)::int FROM wcim_trusted_relationships a JOIN users m ON m.id = CASE WHEN a.source_user_id = $1 THEN a.target_user_id ELSE a.source_user_id END
              JOIN wcim_trusted_relationships b ON (b.source_user_id = m.id AND b.target_user_id = u.id) OR (b.target_user_id = m.id AND b.source_user_id = u.id)
            WHERE (a.source_user_id = $1 OR a.target_user_id = $1) AND m.id <> u.id AND ${canConnectThrough('m')} AND NOT wcim_users_blocked(m.id, u.id) AND NOT wcim_users_blocked(m.id, $1) AND u.show_mutual_connections) AS mutual
           FROM users u JOIN education_records e ON e.user_id = u.id
          WHERE ${eligibleTarget('u', '$1')}
            AND (CAST($2 AS uuid) IS NULL OR (e.institution_id = $2 AND e.show_institution))
            AND (CAST($3 AS uuid) IS NULL OR (e.faculty_id = $3 AND e.show_faculty))
            AND (CAST($4 AS uuid) IS NULL OR (e.department_id = $4 AND e.show_faculty))
            AND (CAST($5 AS uuid) IS NULL OR (e.programme_id = $5 AND e.show_programme))
            AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM occupation_records o WHERE o.user_id = u.id AND o.show_occupation AND position($6 in lower(coalesce(o.profession,'') || ' ' || coalesce(o.job_title,''))) > 0))
          GROUP BY u.id)
         SELECT * FROM r ORDER BY coalesce(s_prog, false) DESC, coalesce(s_fac, false) DESC, coalesce(s_inst, false) DESC, lower(display_name), id OFFSET $7 LIMIT 26`, [viewerId, f.institutionId ?? null, f.facultyId ?? null, f.departmentId ?? null, f.programmeId ?? null, f.occupation ? f.occupation.toLowerCase() : null, off]);
      const page = rows.slice(0, 25);
      return ok({ next: rows.length > 25 ? off + 25 : null, people: page.map((r) => ({ displayName: asStr(r.display_name), username: optStr(r.username), avatarUrl: optStr(r.avatar_url),
        // Distinct, never merged: shared attendance is not a mutual connection.
        reasons: [...(r.s_prog ? ['Shared programme'] : []), ...(r.s_fac ? ['Shared faculty'] : []), ...(r.s_inst ? ['Shared institution'] : []), ...(Number(r.mutual) > 0 ? [`${Number(r.mutual)} mutual connection${Number(r.mutual) === 1 ? '' : 's'}`] : [])] })) });
    });
  }
}
export type { ProviderConfig };
