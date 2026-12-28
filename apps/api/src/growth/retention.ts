// Retention. Every period here is documented in docs/data-retention.md; change both together. Safe to run repeatedly from any instance.
import type { PgQueryable } from '../graph/pgStore.ts';
import { expireOffnet } from './offnet.ts';

export const RETENTION = {
  codesDays: 7, deadInviteLinkDays: 90, offnetRedactDays: 30, offnetDeleteDays: 180, closedReportDays: 365, moderationDays: 730, verificationHistoryDays: 730, trustAuditDays: 730, problemReportDays: 30, problemDays: 90,
} as const;

export async function runRetention(c: PgQueryable): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const run = async (name: string, sql: string, params: unknown[] = []) => { out[name] = (await c.query(`${sql} RETURNING 1`, params)).rows.length; };
  out.offnetExpired = await expireOffnet(c);
  await run('codes', `DELETE FROM verification_codes WHERE expires_at < now() - make_interval(days => $1::int)`, [RETENTION.codesDays]);
  await run('institutionCodes', `DELETE FROM institution_invite_codes WHERE expires_at < now() - make_interval(days => $1::int)`, [RETENTION.deadInviteLinkDays]);
  await run('inviteLinks', `DELETE FROM invite_links WHERE greatest(expires_at, coalesce(revoked_at, expires_at)) < now() - make_interval(days => $1::int)`, [RETENTION.deadInviteLinkDays]);
  await run('offnetRedacted', `UPDATE offnet_requests SET target_name = NULL, target_context = NULL, message = NULL
     WHERE closed_at < now() - make_interval(days => $1::int) AND (target_name IS NOT NULL OR target_context IS NOT NULL OR message IS NOT NULL)`, [RETENTION.offnetRedactDays]);
  await run('offnetDeleted', `DELETE FROM offnet_requests WHERE closed_at < now() - make_interval(days => $1::int)`, [RETENTION.offnetDeleteDays]);
  await run('evidenceRefs', `DELETE FROM verification_evidence_refs WHERE retention_until < now()`);
  // A report stays while any appeal about a decision on it is open.
  await run('reports', `DELETE FROM reports r WHERE r.status IN ('dismissed','actioned','reviewed') AND coalesce(r.resolved_at, r.created_at) < now() - make_interval(days => $1::int)
     AND NOT EXISTS (SELECT 1 FROM moderation_actions a JOIN appeals p ON p.action_id = a.id WHERE a.report_id = r.id AND p.status = 'open')`, [RETENTION.closedReportDays]);
  // Decisions are kept while a restriction they imposed is still in force.
  await run('moderationActions', `DELETE FROM moderation_actions a WHERE a.created_at < now() - make_interval(days => $1::int)
     AND NOT EXISTS (SELECT 1 FROM account_restrictions x WHERE x.action_id = a.id AND x.lifted_at IS NULL AND (x.ends_at IS NULL OR x.ends_at > now()))
     AND NOT EXISTS (SELECT 1 FROM appeals p WHERE p.action_id = a.id AND p.status = 'open')`, [RETENTION.moderationDays]);
  await run('identityAppeals', `DELETE FROM appeals WHERE subject_type = 'identity_check' AND decided_at < now() - make_interval(days => $1::int)`, [RETENTION.moderationDays]);
  await run('verificationHistory', `DELETE FROM verification_events WHERE created_at < now() - make_interval(days => $1::int)`, [RETENTION.verificationHistoryDays]);
  await run('trustAudit', `DELETE FROM trust_audit_events WHERE created_at < now() - make_interval(days => $1::int)`, [RETENTION.trustAuditDays]);
  await run('signInCodes', `DELETE FROM auth_codes WHERE created_at < now() - interval '24 hours'`); // includes unfinished sign-ups
  await run('passkeyChallenges', `DELETE FROM webauthn_challenges WHERE expires_at < now()`);
  // Written after migration 0066; on an older database there is nothing to delete.
  if ((await c.query(`SELECT to_regclass('public.app_problems') IS NOT NULL AS there`)).rows[0]?.there === true) {
    await run('problemReports', `DELETE FROM app_problem_reports WHERE created_at < now() - make_interval(days => $1::int)`, [RETENTION.problemReportDays]);
    await run('problems', `DELETE FROM app_problems WHERE last_at < now() - make_interval(days => $1::int)`, [RETENTION.problemDays]);
  }
  await run('rateBuckets', `DELETE FROM rate_limit_buckets WHERE reset_at < now()`);
  await run('bans', `DELETE FROM banned_identifiers WHERE expires_at < now()`);
  return out;
}
