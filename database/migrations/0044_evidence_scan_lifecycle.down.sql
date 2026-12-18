-- LOCAL TEST HARNESS ONLY. Never run against staging or production: it drops scan history and job records.
DROP TRIGGER IF EXISTS evidence_scan_guard ON affiliation_evidence;
DROP FUNCTION IF EXISTS wcim_evidence_scan_guard();
DELETE FROM evidence_access_log WHERE action = 'rekey';
ALTER TABLE evidence_access_log DROP CONSTRAINT IF EXISTS evidence_access_log_action_check;
ALTER TABLE evidence_access_log ADD CONSTRAINT evidence_access_log_action_check CHECK (action IN ('view_case','download','decision','owner_download','purge'));
DROP TABLE IF EXISTS job_runs;
DROP TABLE IF EXISTS evidence_scan_events;
DROP INDEX IF EXISTS evidence_scan_queue_idx;
ALTER TABLE affiliation_evidence DROP CONSTRAINT IF EXISTS evidence_clean_needs_engine, DROP CONSTRAINT IF EXISTS evidence_scan_status_valid;
ALTER TABLE affiliation_evidence DROP COLUMN IF EXISTS scan_status, DROP COLUMN IF EXISTS scan_attempts, DROP COLUMN IF EXISTS scan_next_at, DROP COLUMN IF EXISTS scan_lease_until,
  DROP COLUMN IF EXISTS scan_engine, DROP COLUMN IF EXISTS scan_engine_version, DROP COLUMN IF EXISTS scan_signature, DROP COLUMN IF EXISTS scan_error_code, DROP COLUMN IF EXISTS scanned_at, DROP COLUMN IF EXISTS retention_hold;
