-- Rollback of 0059: live results are lost, waiting photo cases are cancelled. The trigger function of 0059 stays: it also works without the "live" rows.
UPDATE review_cases SET status = 'cancelled', reason_code = 'cancelled', decided_at = now() WHERE kind = 'photo' AND status IN ('capturing','processing','under_review');
UPDATE trust_checks SET status = 'needs_action' WHERE dimension = 'photo' AND status = 'under_review';
DELETE FROM verification_events WHERE dimension = 'live'; DELETE FROM trust_checks WHERE dimension = 'live';
CREATE OR REPLACE FUNCTION wcim_case_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IN ('approved','rejected','cancelled','expired','needs_action') AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM case_files WHERE case_id = NEW.id;
    NEW.sealed_name := NULL; NEW.name_iv := NULL; NEW.name_tag := NULL; NEW.key_version := NULL;
  END IF;
  IF OLD.status IN ('approved','rejected','cancelled','expired') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a closed case stays closed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE review_cases DROP COLUMN member_note;
ALTER TABLE case_files DROP CONSTRAINT case_files_kind_check;
ALTER TABLE case_files ADD CONSTRAINT case_files_kind_check CHECK (kind IN ('document','document_back','selfie'));
ALTER TABLE verification_events DROP CONSTRAINT verification_events_dimension_check;
ALTER TABLE verification_events ADD CONSTRAINT verification_events_dimension_check CHECK (dimension IN ('contact','identity','affiliation','photo','age'));
ALTER TABLE trust_checks DROP CONSTRAINT live_verified_needs_session;
ALTER TABLE trust_checks DROP CONSTRAINT trust_checks_method_check;
ALTER TABLE trust_checks ADD CONSTRAINT trust_checks_method_check CHECK (method IS NULL OR method IN ('live_photo','live_photo_review','document_review'));
ALTER TABLE trust_checks DROP CONSTRAINT trust_checks_dimension_check;
ALTER TABLE trust_checks ADD CONSTRAINT trust_checks_dimension_check CHECK (dimension IN ('photo','age'));
