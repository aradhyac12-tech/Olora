// Scheduled-job observability. A job that exists in code is not thereby running: every run reports here, and overdue jobs are visible and logged.
import type { PgQueryable } from '../graph/pgStore.ts';
import { asStr } from '../social/db.ts';

export interface JobReport { ok: boolean; processed?: number; succeeded?: number; failed?: number; errorCode?: string | null; details?: Record<string, unknown> }
export async function reportJob(c: PgQueryable, name: string, expectedIntervalSeconds: number, r: JobReport): Promise<void> {
  await c.query(`INSERT INTO job_runs (name, expected_interval_seconds, last_attempt_at, last_success_at, last_status, last_error_code, processed, succeeded, failed, details, updated_at)
    VALUES ($1,$2,now(), CASE WHEN $3 THEN now() END, CASE WHEN $3 THEN 'ok' ELSE 'failed' END, $4,$5,$6,$7,$8::jsonb, now())
    ON CONFLICT (name) DO UPDATE SET expected_interval_seconds = $2, last_attempt_at = now(), last_success_at = CASE WHEN $3 THEN now() ELSE job_runs.last_success_at END,
      last_status = CASE WHEN $3 THEN 'ok' ELSE 'failed' END, last_error_code = $4, processed = $5, succeeded = $6, failed = $7, details = $8::jsonb, updated_at = now()`,
    [name, expectedIntervalSeconds, r.ok, r.errorCode ?? null, r.processed ?? 0, r.succeeded ?? 0, r.failed ?? 0, JSON.stringify(r.details ?? {})]);
}
export interface JobRow { name: string; expectedIntervalSeconds: number; lastAttemptAt: string | null; lastSuccessAt: string | null; lastStatus: string | null; lastErrorCode: string | null; processed: number; succeeded: number; failed: number; overdue: boolean; details: unknown }
/** A job is overdue when it has not SUCCEEDED within twice its expected interval (or has never reported but is registered). */
export async function listJobs(c: PgQueryable): Promise<JobRow[]> {
  const { rows } = await c.query(`SELECT *, (last_success_at IS NULL OR last_success_at < now() - make_interval(secs => expected_interval_seconds * 2)) AS overdue FROM job_runs ORDER BY name`);
  const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(String(v)).toISOString());
  return rows.map((r) => ({ name: asStr(r.name), expectedIntervalSeconds: Number(r.expected_interval_seconds), lastAttemptAt: iso(r.last_attempt_at), lastSuccessAt: iso(r.last_success_at), lastStatus: r.last_status === null ? null : asStr(r.last_status),
    lastErrorCode: r.last_error_code === null ? null : asStr(r.last_error_code), processed: Number(r.processed), succeeded: Number(r.succeeded), failed: Number(r.failed), overdue: r.overdue === true, details: r.details }));
}
/** Jobs the service expects to see, so one that NEVER reports is flagged instead of silently absent. */
export const EXPECTED_JOBS: Array<[string, number]> = [['evidence_scan', 120], ['university_retention', 3600]];
export async function registerExpectedJobs(c: PgQueryable): Promise<void> {
  for (const [n, s] of EXPECTED_JOBS) await c.query(`INSERT INTO job_runs (name, expected_interval_seconds) VALUES ($1,$2) ON CONFLICT (name) DO UPDATE SET expected_interval_seconds = $2`, [n, s]);
}
