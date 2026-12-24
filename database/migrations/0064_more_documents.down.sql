-- Cases are kept; the newer kinds become the nearest older one.
UPDATE review_cases SET report = report - 'dates' WHERE report ? 'dates';
ALTER TABLE review_cases DROP CONSTRAINT review_cases_doc_type_check;
UPDATE review_cases SET doc_type = CASE WHEN doc_type = 'travel_document' THEN 'passport' ELSE 'national_id' END WHERE doc_type IN ('driving_licence','residence_permit','travel_document');
ALTER TABLE review_cases ADD CONSTRAINT review_cases_doc_type_check CHECK (doc_type IS NULL OR doc_type IN ('passport','national_id'));
ALTER TABLE review_cases DROP COLUMN issuing_country;
CREATE OR REPLACE FUNCTION wcim_case_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IN ('approved','rejected','cancelled','expired','needs_action') AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM case_files WHERE case_id = NEW.id;
    NEW.sealed_name := NULL; NEW.name_iv := NULL; NEW.name_tag := NULL; NEW.key_version := NULL; NEW.member_note := NULL; NEW.report := NEW.report - 'dob';
  END IF;
  IF OLD.status IN ('approved','rejected','cancelled','expired') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a closed case stays closed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
