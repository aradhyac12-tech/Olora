-- 0044: university evidence is QUARANTINED until a real scanner says otherwise, and scheduled jobs become observable.
--   scan_status: quarantined -> scanning -> clean | rejected | scan_failed (retry: scanning -> quarantined with a backoff; operator re-queue: scan_failed -> quarantined).
-- Every existing evidence row becomes 'quarantined' (nothing is ever marked clean by a migration): reviewers cannot download or decide on it until the scanner has genuinely cleared it.
-- Only code that sets the transaction-local flag olora.scan_worker = '1' (the scan worker) can change scan state; the database enforces the transition graph and refuses a review
-- outcome (document_reviewed / institution_confirmed) for anything not clean. No HTTP route takes a scan result.
ALTER TABLE affiliation_evidence
  ADD COLUMN IF NOT EXISTS scan_status text NOT NULL DEFAULT 'quarantined',
  ADD COLUMN IF NOT EXISTS scan_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scan_next_at timestamptz,
  ADD COLUMN IF NOT EXISTS scan_lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS scan_engine text,
  ADD COLUMN IF NOT EXISTS scan_engine_version text,
  ADD COLUMN IF NOT EXISTS scan_signature text,
  ADD COLUMN IF NOT EXISTS scan_error_code text,
  ADD COLUMN IF NOT EXISTS scanned_at timestamptz,
  ADD COLUMN IF NOT EXISTS retention_hold boolean NOT NULL DEFAULT false;  -- a legitimate hold (dispute, investigation): the retention purge skips it
ALTER TABLE affiliation_evidence DROP CONSTRAINT IF EXISTS evidence_scan_status_valid;
ALTER TABLE affiliation_evidence ADD CONSTRAINT evidence_scan_status_valid CHECK (scan_status IN ('quarantined','scanning','clean','rejected','scan_failed'));
ALTER TABLE affiliation_evidence DROP CONSTRAINT IF EXISTS evidence_clean_needs_engine;
ALTER TABLE affiliation_evidence ADD CONSTRAINT evidence_clean_needs_engine CHECK (scan_status <> 'clean' OR (scan_engine IS NOT NULL AND scan_engine_version IS NOT NULL AND scanned_at IS NOT NULL));
CREATE INDEX IF NOT EXISTS evidence_scan_queue_idx ON affiliation_evidence (created_at) WHERE scan_status IN ('quarantined','scanning') AND blob IS NOT NULL;

CREATE TABLE IF NOT EXISTS evidence_scan_events (
  id bigserial PRIMARY KEY, evidence_id uuid NOT NULL REFERENCES affiliation_evidence(id) ON DELETE CASCADE, at timestamptz NOT NULL DEFAULT now(),
  from_status text NOT NULL, to_status text NOT NULL, attempt integer NOT NULL DEFAULT 0, engine text, engine_version text,
  detail text CHECK (detail IS NULL OR length(detail) <= 200));  -- an error code or a signature name; never file content
CREATE INDEX IF NOT EXISTS evidence_scan_events_idx ON evidence_scan_events (evidence_id, id);

CREATE OR REPLACE FUNCTION wcim_evidence_scan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.scan_status <> 'quarantined' THEN RAISE EXCEPTION 'evidence must start quarantined' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.scan_status IS DISTINCT FROM OLD.scan_status OR NEW.scan_engine IS DISTINCT FROM OLD.scan_engine OR NEW.scanned_at IS DISTINCT FROM OLD.scanned_at THEN
    IF coalesce(current_setting('olora.scan_worker', true), '') <> '1' THEN RAISE EXCEPTION 'only the scan worker may change scan state' USING ERRCODE = '42501'; END IF;
    IF NEW.scan_status IS DISTINCT FROM OLD.scan_status AND NOT (
         (OLD.scan_status = 'quarantined' AND NEW.scan_status = 'scanning')
      OR (OLD.scan_status = 'scanning'    AND NEW.scan_status IN ('clean','rejected','scan_failed','quarantined'))
      OR (OLD.scan_status = 'scan_failed' AND NEW.scan_status = 'quarantined')) THEN
      RAISE EXCEPTION 'illegal scan transition % -> %', OLD.scan_status, NEW.scan_status USING ERRCODE = '23514';
    END IF;
    IF OLD.scan_status IN ('clean','rejected') AND (NEW.scan_engine IS DISTINCT FROM OLD.scan_engine OR NEW.scanned_at IS DISTINCT FROM OLD.scanned_at) THEN
      RAISE EXCEPTION 'a finished scan cannot be rewritten' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('document_reviewed','institution_confirmed') AND NEW.scan_status <> 'clean' THEN
    RAISE EXCEPTION 'evidence that is not scanned clean cannot be reviewed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS evidence_scan_guard ON affiliation_evidence;
CREATE TRIGGER evidence_scan_guard BEFORE INSERT OR UPDATE ON affiliation_evidence FOR EACH ROW EXECUTE FUNCTION wcim_evidence_scan_guard();

ALTER TABLE evidence_access_log DROP CONSTRAINT IF EXISTS evidence_access_log_action_check;
ALTER TABLE evidence_access_log ADD CONSTRAINT evidence_access_log_action_check CHECK (action IN ('view_case','download','decision','owner_download','purge','rekey'));

-- One row per scheduled job: when it last tried, last succeeded, and what it did. A job that exists in code but never reports here is visibly NOT running.
CREATE TABLE IF NOT EXISTS job_runs (
  name text PRIMARY KEY, expected_interval_seconds integer NOT NULL CHECK (expected_interval_seconds > 0),
  last_attempt_at timestamptz, last_success_at timestamptz, last_status text, last_error_code text,
  processed integer NOT NULL DEFAULT 0, succeeded integer NOT NULL DEFAULT 0, failed integer NOT NULL DEFAULT 0, details jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now());

DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['evidence_scan_events','job_runs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON %I FROM %I', t, r); END IF;
    END LOOP;
  END LOOP;
END $$;
