-- LOCAL TEST HARNESS ONLY: restores the 0044 guard body.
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
