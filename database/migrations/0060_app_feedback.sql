-- 0060: stars for the app and bug reports, read by administrators inside Olora. No email is involved.
CREATE TABLE app_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('rating','bug')),
  stars smallint CHECK (stars BETWEEN 1 AND 5),
  body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 1000),
  place text CHECK (place IS NULL OR length(place) <= 40),
  device text CHECK (device IS NULL OR length(device) <= 160),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  done_by uuid REFERENCES users(id) ON DELETE SET NULL, done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rating_has_stars CHECK ((kind = 'rating') = (stars IS NOT NULL)),
  CONSTRAINT bug_has_text CHECK (kind <> 'bug' OR body IS NOT NULL)
);
CREATE UNIQUE INDEX app_feedback_one_rating ON app_feedback (user_id) WHERE kind = 'rating'; -- changing the stars changes the same row
CREATE INDEX app_feedback_open_idx ON app_feedback (kind, updated_at DESC) WHERE status = 'open';
ALTER TABLE app_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_feedback FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE app_feedback FROM %I', r); END IF; END LOOP; END $$;

-- The code that compares two readings of a birth date ends with its case, however the case ends.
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
