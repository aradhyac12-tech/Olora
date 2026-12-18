-- 0046 (forward-only; 0044 and 0045 are untouched): scan claim ownership, internal rejection reasons, and a real privilege boundary for the scanner.
--
-- 1. CLAIM OWNERSHIP. A worker that claims a file receives a random claim token (scan_claim). A finished scan may be applied only by the holder of the CURRENT claim: the row must still be
--    'scanning' with that token and an unexpired lease. A worker whose lease expired, whose file was re-queued and claimed by someone else, or who answers twice, matches nothing and changes nothing.
--    The database also refuses to replace a claim while the row is scanning, and refuses any claim on a row that is not scanning.
-- 2. REJECTION REASON. scan_reason records WHY a file was rejected (internal code): malware_detected | invalid_document_structure | active_content_detected | unsupported_file_type |
--    file_integrity_failure | scanner_rejected. A malformed file is no longer recorded as malware. scan_signature stays reserved for names a scanner reported.
-- 3. PRIVILEGE BOUNDARY. Changing any scanner-owned column now needs BOTH the transaction flag olora.scan_worker = '1' AND membership in the database role olora_scan_worker.
--    The flag alone no longer works: an application role that is not a member cannot impersonate the scanner by setting a flag. The role is created here WITHOUT a password and WITHOUT login;
--    the operator decides how it logs in (docs/PHASE4_2_SCANNER_PRIVILEGES.md). The migrating role is made a member so a single-role deployment keeps working exactly as before
--    (that deployment has no separation; the API logs a warning). A split deployment revokes that membership from the application role and gives the worker its own login.
--    The role gets column-level grants on exactly what the worker reads and writes, and row level security policies for it; nothing else.
-- Reviewer, owner and admin columns are untouched: the guard still lets any role change them as before.

ALTER TABLE affiliation_evidence ADD COLUMN IF NOT EXISTS scan_claim uuid;
ALTER TABLE affiliation_evidence ADD COLUMN IF NOT EXISTS scan_reason text;
ALTER TABLE affiliation_evidence DROP CONSTRAINT IF EXISTS evidence_scan_reason_valid;
ALTER TABLE affiliation_evidence ADD CONSTRAINT evidence_scan_reason_valid CHECK (scan_reason IS NULL OR scan_reason IN
  ('malware_detected','invalid_document_structure','active_content_detected','unsupported_file_type','file_integrity_failure','scanner_rejected'));
-- Rows rejected before this migration were recorded as malware by the old worker; keep what was recorded, never guess a different reason.
UPDATE affiliation_evidence SET scan_reason = 'malware_detected' WHERE scan_status = 'rejected' AND scan_reason IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS evidence_scan_claim_uidx ON affiliation_evidence (scan_claim) WHERE scan_claim IS NOT NULL;
-- A row that is scanning right now has no claim (it was claimed by the old worker): it simply expires and is re-queued, as before.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'olora_scan_worker') THEN CREATE ROLE olora_scan_worker NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'olora_scan_worker could not be created (the migrating role lacks CREATEROLE). Scan state cannot change until it exists: create it, then re-run this migration.';
END $$;

CREATE OR REPLACE FUNCTION wcim_evidence_scan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE flag boolean := coalesce(current_setting('olora.scan_worker', true), '') = '1';
        is_worker boolean := to_regrole('olora_scan_worker') IS NOT NULL AND pg_has_role(current_user, 'olora_scan_worker', 'member');
        touched boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.scan_status <> 'quarantined' OR NEW.scan_attempts <> 0 OR NEW.scan_next_at IS NOT NULL OR NEW.scan_lease_until IS NOT NULL OR NEW.scan_engine IS NOT NULL
       OR NEW.scan_engine_version IS NOT NULL OR NEW.scan_signature IS NOT NULL OR NEW.scan_error_code IS NOT NULL OR NEW.scanned_at IS NOT NULL
       OR NEW.scan_claim IS NOT NULL OR NEW.scan_reason IS NOT NULL THEN
      RAISE EXCEPTION 'evidence must start quarantined with no scan metadata' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  touched := NEW.scan_status IS DISTINCT FROM OLD.scan_status OR NEW.scan_attempts IS DISTINCT FROM OLD.scan_attempts OR NEW.scan_next_at IS DISTINCT FROM OLD.scan_next_at
          OR NEW.scan_lease_until IS DISTINCT FROM OLD.scan_lease_until OR NEW.scan_engine IS DISTINCT FROM OLD.scan_engine OR NEW.scan_engine_version IS DISTINCT FROM OLD.scan_engine_version
          OR NEW.scan_signature IS DISTINCT FROM OLD.scan_signature OR NEW.scan_error_code IS DISTINCT FROM OLD.scan_error_code OR NEW.scanned_at IS DISTINCT FROM OLD.scanned_at
          OR NEW.scan_claim IS DISTINCT FROM OLD.scan_claim OR NEW.scan_reason IS DISTINCT FROM OLD.scan_reason;
  IF touched THEN
    IF NOT flag THEN RAISE EXCEPTION 'only the scan worker may change scan state' USING ERRCODE = '42501'; END IF;
    IF NOT is_worker THEN RAISE EXCEPTION 'scan state may be changed only by the scanner database role' USING ERRCODE = '42501'; END IF;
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
    -- claim ownership: a claim is created exactly when scanning starts, can never be replaced while scanning, and ends with the scan
    IF NEW.scan_status = 'scanning' AND OLD.scan_status <> 'scanning' AND NEW.scan_claim IS NULL THEN RAISE EXCEPTION 'a scan needs a claim token' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_status = 'scanning' AND OLD.scan_status = 'scanning' AND NEW.scan_claim IS DISTINCT FROM OLD.scan_claim THEN RAISE EXCEPTION 'a claim cannot be replaced while scanning' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_status <> 'scanning' AND NEW.scan_claim IS NOT NULL THEN RAISE EXCEPTION 'a claim exists only while scanning' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_reason IS NOT NULL AND NEW.scan_status <> 'rejected' THEN RAISE EXCEPTION 'a rejection reason belongs to a rejected scan only' USING ERRCODE = '23514'; END IF;
    IF NEW.scan_status = 'rejected' AND NEW.scan_reason IS NULL THEN RAISE EXCEPTION 'a rejection must record its reason' USING ERRCODE = '23514'; END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('document_reviewed','institution_confirmed') AND NEW.scan_status <> 'clean' THEN
    RAISE EXCEPTION 'evidence that is not scanned clean cannot be reviewed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- The migrating role stays able to run the scanner: a single-role deployment (the API connects as the same role that migrates) keeps working. A split deployment REVOKES this from the
-- application role (see the deployment document). A role that cannot grant it just skips, and then scanning is refused until the operator grants membership: fail closed.
DO $$
BEGIN
  IF to_regrole('olora_scan_worker') IS NOT NULL AND NOT pg_has_role(current_user, 'olora_scan_worker', 'member') THEN EXECUTE format('GRANT olora_scan_worker TO %I', current_user); END IF;
EXCEPTION WHEN OTHERS THEN RAISE WARNING 'could not make % a member of olora_scan_worker (%); grant it explicitly if this role runs the scan worker', current_user, SQLERRM;
END $$;

-- Least privilege for the worker role. Column level where the worker needs only part of a table; row level security policies for it only where RLS is on.
DO $$
DECLARE t text; s text;
BEGIN
  IF to_regrole('olora_scan_worker') IS NULL THEN RAISE WARNING 'olora_scan_worker does not exist: no grants made'; RETURN; END IF;
  EXECUTE 'GRANT USAGE ON SCHEMA public TO olora_scan_worker';
  EXECUTE 'REVOKE ALL ON affiliation_evidence, evidence_scan_events, evidence_download_grants, education_records, verification_events, trust_audit_events, job_runs FROM olora_scan_worker';
  -- the evidence rows to scan: what it must read, and the scanner-owned columns plus the few effects of a rejection (status, reason, assignment, the sealed bytes) it may write
  EXECUTE 'GRANT SELECT (id, user_id, education_record_id, status, reason_code, created_at, blob, iv, auth_tag, key_version, content_sha256, scan_status, scan_attempts, scan_next_at, scan_lease_until, scan_engine, scan_engine_version, scan_signature, scan_error_code, scanned_at, scan_claim, scan_reason) ON affiliation_evidence TO olora_scan_worker';
  EXECUTE 'GRANT UPDATE (scan_status, scan_attempts, scan_next_at, scan_lease_until, scan_engine, scan_engine_version, scan_signature, scan_error_code, scanned_at, scan_claim, scan_reason, status, reason_code, assigned_to, blob, iv, auth_tag) ON affiliation_evidence TO olora_scan_worker';
  EXECUTE 'GRANT INSERT ON evidence_scan_events TO olora_scan_worker';
  EXECUTE 'GRANT SELECT (evidence_id, used_at), UPDATE (used_at) ON evidence_download_grants TO olora_scan_worker';
  EXECUTE 'GRANT SELECT (id, verification_level), UPDATE (verification_level, updated_at) ON education_records TO olora_scan_worker';
  EXECUTE 'GRANT INSERT ON verification_events, trust_audit_events TO olora_scan_worker';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE ON job_runs TO olora_scan_worker';
  FOREACH t IN ARRAY ARRAY['evidence_scan_events','verification_events','trust_audit_events'] LOOP
    s := pg_get_serial_sequence(t, 'id'); IF s IS NOT NULL THEN EXECUTE format('GRANT USAGE ON SEQUENCE %s TO olora_scan_worker', s); END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['affiliation_evidence','evidence_scan_events','evidence_download_grants','education_records','verification_events','trust_audit_events'] LOOP
    IF (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = ('public.' || t)::regclass) THEN
      EXECUTE format('DROP POLICY IF EXISTS wcim_scan_worker ON %I', t);
      EXECUTE format('CREATE POLICY wcim_scan_worker ON %I FOR ALL TO olora_scan_worker USING (true) WITH CHECK (true)', t);
    END IF;
  END LOOP;
  -- job_runs: only its own job row
  DROP POLICY IF EXISTS wcim_scan_worker_select ON job_runs; DROP POLICY IF EXISTS wcim_scan_worker_write ON job_runs; DROP POLICY IF EXISTS wcim_scan_worker_update ON job_runs;
  CREATE POLICY wcim_scan_worker_select ON job_runs FOR SELECT TO olora_scan_worker USING (name = 'evidence_scan');
  CREATE POLICY wcim_scan_worker_write  ON job_runs FOR INSERT TO olora_scan_worker WITH CHECK (name = 'evidence_scan');
  CREATE POLICY wcim_scan_worker_update ON job_runs FOR UPDATE TO olora_scan_worker USING (name = 'evidence_scan') WITH CHECK (name = 'evidence_scan');
END $$;
