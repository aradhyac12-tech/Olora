// C. Affiliation verification. Institutions exist only when staff create them. Four methods, each labelled for exactly what it proves:
// an institutional mailbox, a single-use code from the institution's administrator, the administrator's confirmation, or a staff review.
import type { PgQueryable } from '../graph/pgStore.ts';
import type { Logger } from '../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, hasRole, iso, newToken, optStr, sha256, trustAudit, validIds, verificationEvent, TOKEN_RE } from './common.ts';
import { OneTimeCodes, type CodeSent } from './contact.ts';
import type { Mailer } from './mailer.ts';

export const INSTITUTION_TYPES = ['university', 'college', 'company', 'professional_organization', 'other'] as const;
export type InstitutionType = (typeof INSTITUTION_TYPES)[number];
export const RELATIONS = ['student', 'staff', 'alumni', 'employee', 'member'] as const;
export type Relation = (typeof RELATIONS)[number];
export type AffiliationMethod = 'institution_email' | 'institution_invite' | 'admin_confirmation' | 'manual_review';
export const AFFILIATION_REASONS = ['not_confirmed', 'insufficient_information', 'no_longer_affiliated', 'issued_in_error', 'impersonation_confirmed', 'other'] as const;
export const AFFILIATION_VALID_MONTHS = 12;
const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.in', 'icloud.com', 'me.com', 'aol.com',
  'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'rediffmail.com', 'qq.com', '163.com', 'mailinator.com']);

const NOUN: Record<InstitutionType, string> = { university: 'University', college: 'College', company: 'Company', professional_organization: 'Organization', other: 'Institution' };
/** Pure: the only wording used anywhere for a verified affiliation. The email method never claims enrolment or employment. */
export function affiliationLabel(type: InstitutionType, method: AffiliationMethod): string {
  if (method === 'institution_email') return `${NOUN[type]} email confirmed`;
  if (method === 'institution_invite') return `Joined with a ${NOUN[type].toLowerCase()} administrator's invitation`;
  const kind = type === 'company' ? 'Employment affiliation' : `${NOUN[type]} affiliation`;
  return method === 'admin_confirmation' ? `${kind} confirmed` : `${kind} reviewed`;
}

export interface InstitutionView { id: string; name: string; type: InstitutionType; status: 'approved' | 'suspended'; domains: string[]; methods: AffiliationMethod[]; youAdminister: boolean }
export interface AffiliationView {
  id: string; institutionId: string; institutionName: string; institutionType: InstitutionType; relation: Relation; method: AffiliationMethod;
  status: 'pending' | 'verified' | 'rejected' | 'revoked' | 'expired' | 'withdrawn'; label: string; visible: boolean; reasonCode: string | null; verifiedAt: string | null; expiresAt: string | null;
}
export interface AffiliationQueueItem { id: string; institutionName: string; relation: Relation; method: AffiliationMethod; displayName: string; username: string | null; note: string | null; createdAt: string; status: string }

export async function expireAffiliations(c: PgQueryable, userId: string): Promise<void> {
  const r = await c.query(`UPDATE affiliations SET status = 'expired', updated_at = now() WHERE user_id = $1 AND status = 'verified' AND expires_at <= now() RETURNING id`, [userId]);
  for (const row of r.rows) await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: asStr(row.id), event: 'expired', from: 'verified', to: 'expired', actorId: null });
}

const isInstitutionAdmin = async (c: PgQueryable, userId: string, institutionId: string) =>
  (await c.query(`SELECT 1 FROM institution_admins WHERE institution_id = $1 AND user_id = $2`, [institutionId, userId])).rows.length > 0;

export class AffiliationService extends BaseService {
  private readonly mailer: Mailer;
  private readonly codes: OneTimeCodes;
  constructor(pool: SocialPool, mailer: Mailer, logger?: Logger) { super(pool, logger); this.mailer = mailer; this.codes = new OneTimeCodes(pool, mailer, this.log); }

  // ------------------------------------------------------------------ directory
  async institutions(userId: string, query = ''): Promise<Out<InstitutionView[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('institution.list', async () => {
      const admin = await hasRole(this.pool, userId, 'admin');
      const { rows } = await this.pool.query(
        `SELECT i.id, i.name, i.type, i.status,
                ARRAY(SELECT domain FROM institution_domains d WHERE d.institution_id = i.id ORDER BY domain) AS domains,
                EXISTS (SELECT 1 FROM institution_admins a WHERE a.institution_id = i.id) AS has_admin,
                EXISTS (SELECT 1 FROM institution_admins a WHERE a.institution_id = i.id AND a.user_id = $1) AS mine
           FROM institutions i
          WHERE (i.status = 'approved' OR $2::boolean) AND ($3 = '' OR position(lower($3) in lower(i.name)) > 0)
          ORDER BY lower(i.name) LIMIT 100`, [userId, admin, query]);
      return ok(rows.map((r) => {
        const domains = r.domains as string[];
        const methods: AffiliationMethod[] = r.status !== 'approved' ? [] : [
          ...(domains.length && this.mailer.configured ? ['institution_email' as const] : []),
          ...(r.has_admin === true ? ['institution_invite' as const, 'admin_confirmation' as const] : []), 'manual_review' as const];
        return { id: asStr(r.id), name: asStr(r.name), type: asStr(r.type) as InstitutionType, status: asStr(r.status) as 'approved', domains, methods, youAdminister: r.mine === true };
      }));
    });
  }

  async createInstitution(actorId: string, input: { name: string; type: InstitutionType; domains: string[] }): Promise<Out<{ id: string }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    const domains = [...new Set(input.domains.map((d) => d.trim().toLowerCase()))];
    return this.tx<{ id: string }>('institution.create', async (c) => {
      if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
      if (domains.some((d) => PUBLIC_MAIL.has(d))) return fail('INVALID_INPUT');
      const r = await c.query(`INSERT INTO institutions (name, type, created_by) VALUES ($1,$2,$3) RETURNING id`, [input.name.trim(), input.type, actorId]);
      const id = asStr(r.rows[0]!.id);
      for (const d of domains) await c.query(`INSERT INTO institution_domains (domain, institution_id) VALUES ($1,$2)`, [d, id]);
      await trustAudit(c, 'institution_created', actorId, 'institution', id);
      return ok({ id });
    });
  }

  async setInstitutionStatus(actorId: string, id: string, status: 'approved' | 'suspended'): Promise<Out<{ status: string }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: string }>('institution.status', async (c) => {
      if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
      const r = await c.query(`UPDATE institutions SET status = $2 WHERE id = $1 RETURNING id`, [id, status]);
      if (!r.rows[0]) return fail('NOT_FOUND');
      await trustAudit(c, 'institution_status_changed', actorId, 'institution', id, { status });
      return ok({ status });
    });
  }

  async setAdmin(actorId: string, institutionId: string, username: string, grant: boolean): Promise<Out<{ admin: boolean }>> {
    if (!validIds(actorId, institutionId)) return fail('NOT_FOUND');
    return this.tx<{ admin: boolean }>('institution.admin', async (c) => {
      if (!(await hasRole(c, actorId, 'admin'))) return fail('NOT_FOUND');
      const u = await c.query(`SELECT u.id FROM users u, institutions i WHERE u.username = $1 AND u.account_status = 'active' AND i.id = $2`, [username, institutionId]);
      if (!u.rows[0]) return fail('NOT_FOUND');
      const id = asStr(u.rows[0].id);
      if (grant) await c.query(`INSERT INTO institution_admins (institution_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [institutionId, id]);
      else await c.query(`DELETE FROM institution_admins WHERE institution_id = $1 AND user_id = $2`, [institutionId, id]);
      await trustAudit(c, grant ? 'institution_admin_granted' : 'institution_admin_removed', actorId, 'institution', institutionId, { user: id });
      return ok({ admin: grant });
    });
  }

  // ------------------------------------------------------------------ own claims
  async mine(userId: string): Promise<Out<AffiliationView[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<AffiliationView[]>('affiliation.mine', async (c) => {
      await expireAffiliations(c, userId);
      const { rows } = await c.query(
        `SELECT a.*, i.name AS inst_name, i.type AS inst_type, i.status AS inst_status FROM affiliations a JOIN institutions i ON i.id = a.institution_id
          WHERE a.user_id = $1 ORDER BY a.created_at DESC LIMIT 100`, [userId]);
      return ok(rows.map((r) => ({ id: asStr(r.id), institutionId: asStr(r.institution_id), institutionName: asStr(r.inst_name), institutionType: asStr(r.inst_type) as InstitutionType,
        relation: asStr(r.relation) as Relation, method: asStr(r.method) as AffiliationMethod, status: asStr(r.status) as AffiliationView['status'],
        label: affiliationLabel(asStr(r.inst_type) as InstitutionType, asStr(r.method) as AffiliationMethod), visible: r.is_visible === true,
        reasonCode: optStr(r.reason_code), verifiedAt: iso(r.verified_at), expiresAt: iso(r.expires_at) })));
    });
  }

  /** Step 1 of institutional email: the address must be on one of the institution's own domains (exact match). */
  async startEmail(userId: string, institutionId: string, emailIn: string): Promise<Out<CodeSent>> {
    if (!validIds(userId, institutionId)) return fail('NOT_FOUND');
    const email = emailIn.trim().toLowerCase(), domain = email.slice(email.lastIndexOf('@') + 1);
    return this.guard('affiliation.email.start', async () => {
      const r = await this.pool.query(`SELECT i.name FROM institutions i JOIN institution_domains d ON d.institution_id = i.id WHERE i.id = $1 AND i.status = 'approved' AND d.domain = $2`, [institutionId, domain]);
      if (!r.rows[0]) return fail('NOT_ELIGIBLE');
      return this.codes.send(userId, 'institution_email', email, institutionId, 'Confirm your institution email on Olora');
    });
  }

  private async upsertVerified(c: PgQueryable, userId: string, institutionId: string, relation: Relation, method: AffiliationMethod, emailHash: string | null, actorId: string): Promise<string> {
    // A pending or older verified claim for the same institution is superseded by the new proof.
    const prev = await c.query(`UPDATE affiliations SET status = 'withdrawn', updated_at = now() WHERE user_id = $1 AND institution_id = $2 AND status IN ('pending','verified') RETURNING id, is_visible`, [userId, institutionId]);
    const visible = prev.rows.some((r) => r.is_visible === true);
    const r = await c.query(
      `INSERT INTO affiliations (user_id, institution_id, relation, method, status, email_hash, is_visible, verified_at, expires_at)
       VALUES ($1,$2,$3,$4,'verified',$5,$6, now(), now() + make_interval(months => $7::int)) RETURNING id`, [userId, institutionId, relation, method, emailHash, visible, AFFILIATION_VALID_MONTHS]);
    const id = asStr(r.rows[0]!.id);
    await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: id, event: method, to: 'verified', actorId });
    return id;
  }

  async verifyEmail(userId: string, code: string): Promise<Out<{ id: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ id: string }>('affiliation.email.verify', async (c) => {
      const used = await this.codes.consume(c, userId, 'institution_email', code);
      if (!used.ok) return used;
      const inst = await c.query(`SELECT 1 FROM institutions WHERE id = $1 AND status = 'approved' FOR SHARE`, [used.value.institutionId]);
      if (!inst.rows[0]) return fail('NOT_ELIGIBLE');
      // Checked only AFTER the caller proved they read that mailbox, so it reveals nothing to a stranger.
      const taken = await c.query(`SELECT 1 FROM affiliations WHERE email_hash = $1 AND status = 'verified' AND user_id <> $2 AND expires_at > now()`, [used.value.targetHash, userId]);
      if (taken.rows[0]) return fail('ALREADY_EXISTS');
      await c.query(`UPDATE affiliations SET status = 'expired', updated_at = now() WHERE email_hash = $1 AND status = 'verified' AND expires_at <= now()`, [used.value.targetHash]);
      return ok({ id: await this.upsertVerified(c, userId, used.value.institutionId!, 'member', 'institution_email', used.value.targetHash, userId) });
    });
  }

  async redeemInviteCode(userId: string, code: string): Promise<Out<{ id: string }>> {
    if (!validIds(userId) || !TOKEN_RE.test(code)) return fail('CODE_INVALID');
    return this.tx<{ id: string }>('affiliation.invite.redeem', async (c) => {
      const r = await c.query(
        `SELECT k.id, k.institution_id, k.relation, k.created_by FROM institution_invite_codes k JOIN institutions i ON i.id = k.institution_id AND i.status = 'approved'
          WHERE k.token_hash = $1 AND k.used_at IS NULL AND k.revoked_at IS NULL AND k.expires_at > now() FOR UPDATE OF k`, [sha256(code)]);
      const k = r.rows[0];
      if (!k || k.created_by === userId) return fail('CODE_INVALID');
      await c.query(`UPDATE institution_invite_codes SET used_at = now() WHERE id = $1`, [k.id]);
      return ok({ id: await this.upsertVerified(c, userId, asStr(k.institution_id), asStr(k.relation) as Relation, 'institution_invite', null, userId) });
    });
  }

  async claim(userId: string, input: { institutionId: string; relation: Relation; method: 'admin_confirmation' | 'manual_review'; note?: string }): Promise<Out<{ id: string }>> {
    if (!validIds(userId, input.institutionId)) return fail('NOT_FOUND');
    return this.tx<{ id: string }>('affiliation.claim', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`affiliation:${userId}`]);
      await expireAffiliations(c, userId);
      const inst = await c.query(`SELECT EXISTS (SELECT 1 FROM institution_admins a WHERE a.institution_id = i.id AND a.user_id <> $2) AS has_admin FROM institutions i WHERE i.id = $1 AND i.status = 'approved'`, [input.institutionId, userId]);
      if (!inst.rows[0]) return fail('NOT_FOUND');
      if (input.method === 'admin_confirmation' && inst.rows[0].has_admin !== true) return fail('NOT_ELIGIBLE');
      const q = await c.query(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS day FROM affiliations WHERE user_id = $1`, [userId]);
      if (Number(q.rows[0]!.pending) >= 3 || Number(q.rows[0]!.day) >= 5) return fail('QUOTA_EXCEEDED');
      const r = await c.query(`INSERT INTO affiliations (user_id, institution_id, relation, method, status, claim_note) VALUES ($1,$2,$3,$4,'pending',$5) RETURNING id`, [userId, input.institutionId, input.relation, input.method, input.note ?? null]);
      const id = asStr(r.rows[0]!.id);
      await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: id, event: 'claimed', to: 'pending', actorId: userId });
      return ok({ id });
    });
  }

  async withdraw(userId: string, id: string): Promise<Out<{ withdrawn: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ withdrawn: true }>('affiliation.withdraw', async (c) => {
      const cur = await c.query(`SELECT status FROM affiliations WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]);
      if (!cur.rows[0]) return fail('NOT_FOUND');
      if (!['pending', 'verified', 'withdrawn'].includes(asStr(cur.rows[0].status))) return fail('INVALID_STATE');
      if (cur.rows[0].status !== 'withdrawn') {
        await c.query(`UPDATE affiliations SET status = 'withdrawn', is_visible = false, updated_at = now() WHERE id = $1`, [id]);
        await verificationEvent(c, { userId, dimension: 'affiliation', subjectId: id, event: 'withdrawn', from: asStr(cur.rows[0].status), to: 'withdrawn', actorId: userId });
      }
      return ok({ withdrawn: true as const });
    });
  }

  async setVisibility(userId: string, id: string, visible: boolean): Promise<Out<{ visible: boolean }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND');
    return this.tx<{ visible: boolean }>('affiliation.visibility', async (c) => {
      const r = await c.query(`UPDATE affiliations SET is_visible = $3, updated_at = now() WHERE id = $1 AND user_id = $2 AND status = 'verified' RETURNING id`, [id, userId, visible]);
      return r.rows[0] ? ok({ visible }) : fail('NOT_FOUND');
    });
  }

  // ------------------------------------------------------------------ institution administrators and staff reviewers
  /** Pending claims the actor may decide: admin_confirmation for institutions they administer; manual_review for staff identity reviewers. */
  async queue(actorId: string): Promise<Out<AffiliationQueueItem[]>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('affiliation.queue', async () => {
      const staff = await hasRole(this.pool, actorId, 'identity_reviewer');
      const { rows } = await this.pool.query(
        `SELECT a.id, i.name AS inst, a.relation, a.method, a.status, u.display_name, u.username, a.claim_note, a.created_at
           FROM affiliations a JOIN institutions i ON i.id = a.institution_id JOIN users u ON u.id = a.user_id
          WHERE a.user_id <> $1 AND a.status IN ('pending','verified') AND (
                ($2::boolean AND a.method = 'manual_review')
             OR EXISTS (SELECT 1 FROM institution_admins x WHERE x.institution_id = a.institution_id AND x.user_id = $1))
          ORDER BY (a.status = 'verified'), a.created_at LIMIT 100`, [actorId, staff]);
      return ok(rows.map((r) => ({ id: asStr(r.id), institutionName: asStr(r.inst), relation: asStr(r.relation) as Relation, method: asStr(r.method) as AffiliationMethod,
        displayName: asStr(r.display_name), username: optStr(r.username), note: optStr(r.claim_note), createdAt: iso(r.created_at)!, status: asStr(r.status) })));
    });
  }

  async decide(actorId: string, id: string, d: { decision: 'approve' | 'reject' | 'revoke'; reasonCode?: string; evidenceReference?: string }): Promise<Out<{ status: string }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: string }>('affiliation.decide', async (c) => {
      const cur = await c.query(`SELECT a.user_id, a.institution_id, a.method, a.status, i.status AS inst_status FROM affiliations a JOIN institutions i ON i.id = a.institution_id WHERE a.id = $1 FOR UPDATE OF a`, [id]);
      const a = cur.rows[0];
      if (!a) return fail('NOT_FOUND');
      const admin = await isInstitutionAdmin(c, actorId, asStr(a.institution_id));
      const staff = await hasRole(c, actorId, 'identity_reviewer');
      const allowed = d.decision === 'revoke' ? admin || staff : a.method === 'admin_confirmation' ? admin : a.method === 'manual_review' ? staff : false;
      if (!allowed) return fail('NOT_FOUND'); // same answer as unknown id: no probing of other institutions' claims
      if (a.user_id === actorId) return fail('CONFLICT_OF_INTEREST');
      const from = asStr(a.status);
      if (d.decision === 'revoke' ? from !== 'verified' : from !== 'pending') return fail('INVALID_STATE');
      if (d.decision === 'approve' && a.inst_status !== 'approved') return fail('INVALID_STATE');
      if (d.decision !== 'approve' && !(AFFILIATION_REASONS as readonly string[]).includes(d.reasonCode ?? '')) return fail('INVALID_INPUT');
      const to = d.decision === 'approve' ? 'verified' : d.decision === 'reject' ? 'rejected' : 'revoked';
      await c.query(
        `UPDATE affiliations SET status = $2, reviewer_id = $3, reason_code = $4, updated_at = now(),
                verified_at = CASE WHEN $2 = 'verified' THEN now() ELSE verified_at END,
                expires_at  = CASE WHEN $2 = 'verified' THEN now() + make_interval(months => $5::int) ELSE expires_at END,
                claim_note  = NULL WHERE id = $1`, [id, to, actorId, d.decision === 'approve' ? null : d.reasonCode, AFFILIATION_VALID_MONTHS]);
      if (d.evidenceReference) await c.query(`INSERT INTO verification_evidence_refs (user_id, dimension, reference, created_by, retention_until) VALUES ($1,'affiliation',$2,$3, now() + interval '730 days')`, [a.user_id, d.evidenceReference, actorId]);
      await verificationEvent(c, { userId: asStr(a.user_id), dimension: 'affiliation', subjectId: id, event: d.decision, from, to, actorId, reason: d.decision === 'approve' ? null : d.reasonCode });
      await trustAudit(c, `affiliation_${d.decision}`, actorId, 'affiliation', id);
      return ok({ status: to });
    });
  }

  async createInviteCode(actorId: string, institutionId: string, relation: Relation, expiresInDays: number): Promise<Out<{ id: string; code: string; expiresAt: string }>> {
    if (!validIds(actorId, institutionId)) return fail('NOT_FOUND');
    return this.tx<{ id: string; code: string; expiresAt: string }>('affiliation.code.create', async (c) => {
      const r0 = await c.query(`SELECT 1 FROM institution_admins a JOIN institutions i ON i.id = a.institution_id AND i.status = 'approved' WHERE a.institution_id = $1 AND a.user_id = $2`, [institutionId, actorId]);
      if (!r0.rows[0]) return fail('NOT_FOUND');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`instcode:${institutionId}`]);
      const n = await c.query(`SELECT count(*)::int AS n FROM institution_invite_codes WHERE institution_id = $1 AND created_at > now() - interval '24 hours'`, [institutionId]);
      if (Number(n.rows[0]!.n) >= 100) return fail('QUOTA_EXCEEDED');
      const code = newToken();
      const r = await c.query(`INSERT INTO institution_invite_codes (institution_id, relation, token_hash, created_by, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(days => $5::int)) RETURNING id, expires_at`, [institutionId, relation, sha256(code), actorId, expiresInDays]);
      await trustAudit(c, 'institution_code_created', actorId, 'institution', institutionId, { relation });
      return ok({ id: asStr(r.rows[0]!.id), code, expiresAt: iso(r.rows[0]!.expires_at)! });
    });
  }
  async inviteCodes(actorId: string, institutionId: string): Promise<Out<Array<{ id: string; relation: string; expiresAt: string; status: string }>>> {
    if (!validIds(actorId, institutionId)) return fail('NOT_FOUND');
    return this.guard('affiliation.code.list', async () => {
      if (!(await isInstitutionAdmin(this.pool, actorId, institutionId))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`SELECT id, relation, expires_at, CASE WHEN used_at IS NOT NULL THEN 'used' WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at <= now() THEN 'expired' ELSE 'active' END AS status
        FROM institution_invite_codes WHERE institution_id = $1 ORDER BY created_at DESC LIMIT 100`, [institutionId]);
      return ok(rows.map((r) => ({ id: asStr(r.id), relation: asStr(r.relation), expiresAt: iso(r.expires_at)!, status: asStr(r.status) })));
    });
  }
  async revokeInviteCode(actorId: string, codeId: string): Promise<Out<{ revoked: true }>> {
    if (!validIds(actorId, codeId)) return fail('NOT_FOUND');
    return this.tx<{ revoked: true }>('affiliation.code.revoke', async (c) => {
      const r = await c.query(`UPDATE institution_invite_codes k SET revoked_at = coalesce(revoked_at, now()) WHERE k.id = $1 AND EXISTS (SELECT 1 FROM institution_admins a WHERE a.institution_id = k.institution_id AND a.user_id = $2) RETURNING k.id`, [codeId, actorId]);
      return r.rows[0] ? ok({ revoked: true as const }) : fail('NOT_FOUND');
    });
  }
}
