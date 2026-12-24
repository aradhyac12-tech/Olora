-- 0064: a passport is not required. More kinds of government documents, and which country issued them. Existing cases and results are not touched.
ALTER TABLE review_cases DROP CONSTRAINT review_cases_doc_type_check;
ALTER TABLE review_cases ADD CONSTRAINT review_cases_doc_type_check CHECK (doc_type IS NULL OR doc_type IN ('passport','national_id','driving_licence','residence_permit','travel_document'));
ALTER TABLE review_cases ADD COLUMN issuing_country text CHECK (issuing_country IS NULL OR issuing_country ~ '^[A-Z]{2}$'); -- private: only the member and a reviewer ever see it
-- Whatever ends a case also ends every code made from what is printed on the document.
CREATE OR REPLACE FUNCTION wcim_case_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IN ('approved','rejected','cancelled','expired','needs_action') AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM case_files WHERE case_id = NEW.id;
    NEW.sealed_name := NULL; NEW.name_iv := NULL; NEW.name_tag := NULL; NEW.key_version := NULL; NEW.member_note := NULL; NEW.report := NEW.report - 'dob' - 'dates';
  END IF;
  IF OLD.status IN ('approved','rejected','cancelled','expired') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a closed case stays closed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
