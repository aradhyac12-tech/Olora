-- 0045 (forward-only fix on top of 0044, which may already be applied): the scan guard now protects EVERY scanner-owned column, not only status / engine / scanned_at.
--   Scanner-owned: scan_status, scan_attempts, scan_next_at, scan_lease_until, scan_engine, scan_engine_version, scan_signature, scan_error_code, scanned_at.
--   1. Changing any of them needs the transaction-local flag olora.scan_worker = '1' (set only by the scan worker).
--   2. A finished scan (clean / rejected) is frozen: no scanner-owned column may change at all, not even by the worker. A rejected file never becomes downloadable again.
--   3. Even the worker is bound: attempts only go +1 on quarantined->scanning or back to 0 on the operator re-queue (scan_failed->quarantined); a lease exists only while scanning;
--      a signature only on a rejected row; scanned_at only on a finished scan; a clean row must carry engine, version and scanned_at (constraint from 0044).
--   4. A new row must start quarantined with every scanner column at its default.
-- Unrelated columns (owner, reviewer, admin fields, status workflow, retention_hold, blob rekey) stay writable as before. The flag is a convention for code running inside this
-- application's database role; it is not a defence against someone who can run arbitrary SQL as that role (see docs/PHASE4_1_FINAL_REPORT.md).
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
