// Impersonation reports from the reporter's side. Filing never changes anything about the reported account: only a reviewer can act.
import { createHash } from 'node:crypto';
import type { Logger } from '../introductions/logger.ts';
import type { Subject } from '../contracts/index.ts';
import { findByUsername } from '../social/username.ts';
import type { SafetyService } from '../social/safety.ts';
import { audit, asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, iso, optStr, validIds } from '../trust/common.ts';

export const IMPERSONATION_REASONS = ['impersonating_me', 'fake_identity', 'duplicate_profile', 'misleading_affiliation', 'stolen_photo', 'deception'] as const;
export type ImpersonationReason = (typeof IMPERSONATION_REASONS)[number];
/** A link is accepted only where it can actually show something: the real person's profile or the original photo. */
export const EVIDENCE_ALLOWED: ReadonlySet<ImpersonationReason> = new Set(['impersonating_me', 'duplicate_profile', 'stolen_photo']);

export type ImpersonationSubject = Subject | { username: string };
export interface ImpersonationInput { subject: ImpersonationSubject; reason: ImpersonationReason; details?: string; evidenceUrl?: string; alsoBlock?: boolean }
export interface MyReport { id: string; reason: string; kind: string; status: 'open' | 'needs_info' | 'reviewed' | 'dismissed' | 'actioned'; reportedName: string; createdAt: string; resolvedAt: string | null; infoRequest: string | null; replied: boolean }

export class ReportService extends BaseService {
  private readonly safety: SafetyService;
  private readonly perDay: number;
  constructor(pool: SocialPool, safety: SafetyService, o: { logger?: Logger; maxReportsPerDay?: number } = {}) { super(pool, o.logger); this.safety = safety; this.perDay = o.maxReportsPerDay ?? 20; }

  async file(userId: string, input: ImpersonationInput, idempotencyKey: string): Promise<Out<{ id: string; status: string; duplicate: boolean; blocked: boolean }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    if (input.evidenceUrl && !EVIDENCE_ALLOWED.has(input.reason)) return fail('INVALID_INPUT');
    type R = { id: string; status: string; duplicate: boolean; blocked: boolean };
    const hash = createHash('sha256').update(JSON.stringify([input.subject, input.reason, input.details ?? null, input.evidenceUrl ?? null, input.alsoBlock ?? false])).digest('hex');
    return this.tx<R>('impersonation.file', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`report:${userId}`]);
      const prev = await c.query(`SELECT request_hash, response FROM mutation_idempotency WHERE user_id = $1 AND scope = 'impersonation.create' AND idempotency_key = $2`, [userId, idempotencyKey]);
      if (prev.rows[0]) return asStr(prev.rows[0].request_hash) === hash ? ok(prev.rows[0].response as R) : fail('IDEMPOTENCY_CONFLICT');
      const target = 'username' in input.subject ? (await findByUsername(c, userId, input.subject.username))?.targetId ?? null : (await this.safety.resolveSubject(c, userId, input.subject))?.userId ?? null;
      if (!target || target === userId) return fail('NOT_FOUND');
      const open = await c.query(`SELECT id, status FROM reports WHERE reporter_id = $1 AND reported_user_id = $2 AND kind = 'impersonation' AND status IN ('open','needs_info')`, [userId, target]);
      let out: R;
      if (open.rows[0]) out = { id: asStr(open.rows[0].id), status: asStr(open.rows[0].status), duplicate: true, blocked: false };
      else {
        const n = await c.query(`SELECT count(*)::int AS n FROM reports WHERE reporter_id = $1 AND created_at > now() - interval '24 hours'`, [userId]);
        if (Number(n.rows[0]!.n) >= this.perDay) return fail('QUOTA_EXCEEDED');
        const r = await c.query(`INSERT INTO reports (reporter_id, reported_user_id, kind, reason, details, evidence_url) VALUES ($1,$2,'impersonation',$3,$4,$5) RETURNING id`,
          [userId, target, input.reason, input.details ?? null, input.evidenceUrl ?? null]);
        out = { id: asStr(r.rows[0]!.id), status: 'open', duplicate: false, blocked: false };
        await audit(c, { type: 'report_filed', actorId: userId, subjectUserId: target, metadata: { kind: 'impersonation', reason: input.reason } });
      }
      if (input.alsoBlock) out.blocked = await this.safety.blockUserOn(c, userId, target);
      await c.query(`INSERT INTO mutation_idempotency (user_id, scope, idempotency_key, request_hash, response) VALUES ($1,'impersonation.create',$2,$3,$4::jsonb)`, [userId, idempotencyKey, hash, JSON.stringify(out)]);
      return ok(out);
    });
  }

  /** Only the reporter's own reports; no reviewer notes, no information about what happened to the other account beyond the status. */
  async mine(userId: string): Promise<Out<MyReport[]>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('report.mine', async () => {
      const { rows } = await this.pool.query(`SELECT r.id, r.reason, r.kind, r.status, r.created_at, r.resolved_at, r.info_request, r.reporter_reply, u.display_name
        FROM reports r JOIN users u ON u.id = r.reported_user_id WHERE r.reporter_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [userId]);
      return ok(rows.map((r) => ({ id: asStr(r.id), reason: asStr(r.reason), kind: asStr(r.kind), status: asStr(r.status) as MyReport['status'], reportedName: asStr(r.display_name),
        createdAt: iso(r.created_at)!, resolvedAt: iso(r.resolved_at), infoRequest: r.status === 'needs_info' ? optStr(r.info_request) : null, replied: r.reporter_reply !== null })));
    });
  }

  async reply(userId: string, reportId: string, text: string): Promise<Out<{ status: 'open' }>> {
    if (!validIds(userId, reportId)) return fail('NOT_FOUND');
    return this.tx<{ status: 'open' }>('report.reply', async (c) => {
      const cur = await c.query(`SELECT status FROM reports WHERE id = $1 AND reporter_id = $2 FOR UPDATE`, [reportId, userId]);
      if (!cur.rows[0]) return fail('NOT_FOUND');
      if (cur.rows[0].status !== 'needs_info') return fail('INVALID_STATE');
      await c.query(`UPDATE reports SET status = 'open', reporter_reply = $2 WHERE id = $1`, [reportId, text]);
      return ok({ status: 'open' as const });
    });
  }
}
