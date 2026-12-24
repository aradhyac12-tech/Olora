-- 0059: "a live person was here" and "the profile photo shows that person" become two results. Additive, after 0058.
ALTER TABLE trust_checks DROP CONSTRAINT trust_checks_dimension_check;
ALTER TABLE trust_checks ADD CONSTRAINT trust_checks_dimension_check CHECK (dimension IN ('live','photo','age'));
ALTER TABLE trust_checks DROP CONSTRAINT trust_checks_method_check;
ALTER TABLE trust_checks ADD CONSTRAINT trust_checks_method_check CHECK (method IS NULL OR method IN ('live_photo','live_photo_review','document_review','live_session','live_session_review'));
ALTER TABLE trust_checks ADD CONSTRAINT live_verified_needs_session CHECK (dimension <> 'live' OR status <> 'verified' OR (method IN ('live_session','live_session_review') AND verified_at IS NOT NULL AND expires_at IS NOT NULL));
ALTER TABLE verification_events DROP CONSTRAINT verification_events_dimension_check;
ALTER TABLE verification_events ADD CONSTRAINT verification_events_dimension_check CHECK (dimension IN ('contact','identity','affiliation','live','photo','age'));
-- A person who asks a reviewer sends up to three live pictures, and may say why the movements or the comparison are difficult.
ALTER TABLE case_files DROP CONSTRAINT case_files_kind_check;
ALTER TABLE case_files ADD CONSTRAINT case_files_kind_check CHECK (kind IN ('document','document_back','selfie','selfie_2','selfie_3'));
ALTER TABLE review_cases ADD COLUMN member_note text CHECK (member_note IS NULL OR length(member_note) <= 300);
-- The note may say something about a person's health: it goes with the pictures.
CREATE OR REPLACE FUNCTION wcim_case_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status IN ('approved','rejected','cancelled','expired','needs_action') AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM case_files WHERE case_id = NEW.id;
    NEW.sealed_name := NULL; NEW.name_iv := NULL; NEW.name_tag := NULL; NEW.key_version := NULL; NEW.member_note := NULL;
  END IF;
  IF OLD.status IN ('approved','rejected','cancelled','expired') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'a closed case stays closed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- As in 0058, and: a new photo ends only the match. The live result stays, and a case that asked for both goes back to the member.
CREATE OR REPLACE FUNCTION wcim_photo_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE uid uuid := COALESCE(NEW.user_id, OLD.user_id); now_sha text := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE encode(sha256(NEW.image), 'hex') END; was record;
BEGIN
  SELECT status, photo_sha256, verified_at INTO was FROM trust_checks WHERE user_id = uid AND dimension = 'photo' FOR UPDATE;
  IF FOUND AND was.photo_sha256 IS NOT NULL AND was.photo_sha256 IS DISTINCT FROM now_sha AND was.status IN ('verified','under_review','processing') THEN
    UPDATE trust_checks SET status = 'expired', reason_code = 'photo_changed', updated_at = now() WHERE user_id = uid AND dimension = 'photo';
    UPDATE review_cases SET status = 'cancelled', reason_code = 'photo_changed', decided_at = now() WHERE user_id = uid AND kind = 'photo' AND status IN ('capturing','processing','under_review');
    UPDATE trust_checks SET status = 'needs_action', reason_code = 'photo_changed', updated_at = now() WHERE user_id = uid AND dimension = 'live' AND status = 'under_review';
    INSERT INTO verification_events (user_id, dimension, event, from_status, to_status, actor_id, reason_code) VALUES (uid, 'photo', 'photo_changed', was.status, 'expired', NULL, 'photo_changed');
    IF was.status = 'verified' AND was.verified_at > now() - interval '24 hours' THEN
      INSERT INTO integrity_signals (user_id, kind) VALUES (uid, 'photo_changed_after_check') ON CONFLICT (user_id, kind) WHERE seen_at IS NULL DO UPDATE SET n = integrity_signals.n + 1, last_at = now();
    END IF;
  END IF;
  RETURN NULL;
END $$;
