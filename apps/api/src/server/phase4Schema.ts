// Phase 4 / 4.1 schema guard. The API never runs migrations itself; at start-up it checks that migrations 0044 and 0045 are present and says EXACTLY what is missing.
// When anything is missing the evidence scan worker and the university sweep are not started (so the scanner is never presented as operational), and the log
// is written once, then repeated at most hourly while the schema is still incomplete.
export type Q = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> };
export const SCAN_COLUMNS = ['scan_status', 'scan_attempts', 'scan_next_at', 'scan_lease_until', 'scan_engine', 'scan_engine_version', 'scan_signature', 'scan_error_code', 'scanned_at', 'retention_hold'] as const;
export type Missing = { migration: string; object: string };
export type SchemaState = { ok: boolean; missing: Missing[] };
/** The 0045 guard body carries this sentence; 0044's does not. */
const GUARD_0045_MARK = 'scan_attempts may only count';

export async function checkPhase4Schema(db: Q): Promise<SchemaState> {
  const missing: Missing[] = [];
  const cols = new Set((await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'affiliation_evidence'`)).rows.map((r) => String(r.column_name)));
  for (const c of SCAN_COLUMNS) if (!cols.has(c)) missing.push({ migration: '0044_evidence_scan_lifecycle', object: `affiliation_evidence.${c}` });
  const tables = new Set((await db.query(`SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND relname IN ('evidence_scan_events','job_runs')`)).rows.map((r) => String(r.relname)));
  for (const t of ['evidence_scan_events', 'job_runs']) if (!tables.has(t)) missing.push({ migration: '0044_evidence_scan_lifecycle', object: `table ${t}` });
  const fn = (await db.query(`SELECT prosrc FROM pg_proc WHERE proname = 'wcim_evidence_scan_guard'`)).rows;
  if (!fn.length) missing.push({ migration: '0044_evidence_scan_lifecycle', object: 'function wcim_evidence_scan_guard' });
  else if (!String(fn[0]!.prosrc).includes(GUARD_0045_MARK)) missing.push({ migration: '0045_evidence_scan_metadata_guard', object: 'function wcim_evidence_scan_guard (still the 0044 body: only status/engine/time are protected)' });
  const trg = (await db.query(`SELECT tgenabled FROM pg_trigger WHERE tgname = 'evidence_scan_guard' AND NOT tgisinternal AND tgrelid = 'public.affiliation_evidence'::regclass`)).rows;
  if (!trg.length) missing.push({ migration: '0044_evidence_scan_lifecycle', object: 'trigger evidence_scan_guard on affiliation_evidence' });
  else if (String(trg[0]!.tgenabled) === 'D') missing.push({ migration: '0044_evidence_scan_lifecycle', object: 'trigger evidence_scan_guard is DISABLED' });
  return { ok: missing.length === 0, missing };
}

export type Log = { error(msg: string, f?: Record<string, unknown>): void; warn(msg: string, f?: Record<string, unknown>): void; info(msg: string, f?: Record<string, unknown>): void };
/** One precise log line per distinct missing set, then a reminder at most once per `remindMs`. Pure of timers so tests can drive it. */
export function makeSchemaReporter(log: Log, remindMs = 60 * 60_000, now: () => number = Date.now) {
  let last = ''; let at = 0;
  return (s: SchemaState): void => {
    if (s.ok) { if (last !== '') log.info('db.phase4_schema_ok', {}); last = ''; at = 0; return; }
    const key = s.missing.map((m) => `${m.migration}:${m.object}`).join('|');
    if (key === last && now() - at < remindMs) return;
    last = key; at = now();
    log.error('db.migration_missing', { migrations: [...new Set(s.missing.map((m) => m.migration))], missing: s.missing, scanner: 'NOT operational: evidence stays quarantined and the scan worker and university sweep are not started',
      hint: 'apply the listed files from database/migrations/ in order (the API never migrates itself), then restart' });
  };
}
