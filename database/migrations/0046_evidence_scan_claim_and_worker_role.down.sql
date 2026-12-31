-- LOCAL TEST HARNESS ONLY: reverts 0046. Restores the 0045 guard body, drops the new columns, the policies and the role (the role is dropped only if nothing else depends on it).
DO $$ BEGIN IF to_regrole('olora_scan_worker') IS NOT NULL THEN
  EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker ON affiliation_evidence'; EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker ON evidence_scan_events'; EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker ON evidence_download_grants';
  IF to_regclass('public.education_records') IS NOT NULL THEN EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker ON education_records'; END IF;
  EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker_select ON job_runs'; EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker_write ON job_runs'; EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker_update ON job_runs';
  EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker ON verification_events'; EXECUTE 'DROP POLICY IF EXISTS wcim_scan_worker ON trust_audit_events';
END IF; END $$;
CREATE OR REPLACE FUNCTION wcim_evidence_scan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE worker boolean := coalesce(current_setting('olora.scan_worker', true), '') = '1'; touched boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.scan_status <> 'quarantined' OR NEW.scan_attempts <> 0 OR NEW.scan_next_at IS NOT NULL OR NEW.scan_lease_until IS NOT NULL OR NEW.scan_engine IS NOT NULL
       OR NEW.scan_engine_version IS NOT NULL OR NEW.scan_signature IS NOT NULL OR NEW.scan_error_code IS NOT NULL OR NEW.scanned_at IS NOT NULL THEN
      RAISE EXCEPTION 'evidence must start quarantined with no scan metadata' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  touched := NEW.scan_status IS DISTINCT FROM OLD.scan_status OR NEW.scan_attempts IS DISTINCT FROM OLD.scan_attempts OR NEW.scan_next_at IS DISTINCT FROM OLD.scan_next_at
          OR NEW.scan_lease_until IS DISTINCT FROM OLD.scan_lease_until OR NEW.scan_engine IS DISTINCT FROM OLD.scan_engine OR NEW.scan_engine_version IS DISTINCT FROM OLD.scan_engine_version
          OR NEW.scan_signature IS DISTINCT FROM OLD.scan_signature OR NEW.scan_error_code IS DISTINCT FROM OLD.scan_error_code OR NEW.scanned_at IS DISTINCT FROM OLD.scanned_at;
  IF touched THEN
    IF NOT worker THEN RAISE EXCEPTION 'only the scan worker may change scan state' USING ERRCODE = '42501'; END IF;
    IF OLD.scan_status IN ('clean','rejected') THEN RAISE EXCEPTION 'a finished scan cannot be rewritten' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_status IS DISTINCT FROM OLD.scan_status AND NOT (
         (OLD.scan_status = 'quarantined' AND NEW.scan_status = 'scanning')
      OR (OLD.scan_status = 'scanning'    AND NEW.scan_status IN ('clean','rejected','scan_failed','quarantined'))
      OR (OLD.scan_status = 'scan_failed' AND NEW.scan_status = 'quarantined')) THEN
      RAISE EXCEPTION 'illegal scan transition % -> %', OLD.scan_status, NEW.scan_status USING ERRCODE = '23514';
    END IF;
    IF NEW.scan_attempts IS DISTINCT FROM OLD.scan_attempts AND NOT (
         (OLD.scan_status = 'quarantined' AND NEW.scan_status = 'scanning' AND NEW.scan_attempts = OLD.scan_attempts + 1)
      OR (OLD.scan_status = 'scan_failed' AND NEW.scan_status = 'quarantined' AND NEW.scan_attempts = 0)) THEN
      RAISE EXCEPTION 'scan_attempts may only count a new scan or be reset by an operator re-queue' USING ERRCODE = '23514';
    END IF;
    IF NEW.scan_lease_until IS NOT NULL AND NEW.scan_status <> 'scanning' THEN RAISE EXCEPTION 'a lease exists only while scanning' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_signature IS NOT NULL AND NEW.scan_status <> 'rejected' THEN RAISE EXCEPTION 'a signature belongs to a rejected scan only' USING ERRCODE = '23514'; END IF;
    IF NEW.scanned_at IS NOT NULL AND NEW.scan_status NOT IN ('clean','rejected') THEN RAISE EXCEPTION 'scanned_at belongs to a finished scan only' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_status IN ('clean','rejected') AND (NEW.scan_engine IS NULL OR NEW.scan_engine_version IS NULL OR NEW.scanned_at IS NULL) THEN
      RAISE EXCEPTION 'a finished scan must record engine, version and time' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('document_reviewed','institution_confirmed') AND NEW.scan_status <> 'clean' THEN
    RAISE EXCEPTION 'evidence that is not scanned clean cannot be reviewed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP INDEX IF EXISTS evidence_scan_claim_uidx;
ALTER TABLE affiliation_evidence DROP CONSTRAINT IF EXISTS evidence_scan_reason_valid;
ALTER TABLE affiliation_evidence DROP COLUMN IF EXISTS scan_claim; ALTER TABLE affiliation_evidence DROP COLUMN IF EXISTS scan_reason;
DO $$ BEGIN IF to_regrole('olora_scan_worker') IS NOT NULL THEN EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM olora_scan_worker'; EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM olora_scan_worker'; EXECUTE 'REVOKE USAGE ON SCHEMA public FROM olora_scan_worker'; EXECUTE 'DROP ROLE olora_scan_worker'; END IF; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'olora_scan_worker kept: %', SQLERRM; END $$;
