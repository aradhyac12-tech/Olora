-- 0058: photo check, age check and document review. Additive: no existing row or column changes meaning.
-- Each dimension has its own record: account (contact_verifications, user_contacts), photo and age (trust_checks), identity (identity_checks, unchanged table).
-- Kept: outcomes, dates, coded reasons. Never kept: birth dates, document numbers, names from documents, face numbers, live frames.
-- Document images exist only while a case waits for a reviewer, encrypted by the API (AES-256-GCM), and are deleted with the decision.

CREATE TABLE trust_checks (
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dimension    text NOT NULL CHECK (dimension IN ('photo','age')),
  status       text NOT NULL CHECK (status IN ('pending','processing','needs_action','under_review','verified','rejected','expired','revoked')),
  reason_code  text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z0-9_]{3,40}$'),
  method       text CHECK (method IS NULL OR method IN ('live_photo','live_photo_review','document_review')),
  photo_sha256 text CHECK (photo_sha256 IS NULL OR photo_sha256 ~ '^[0-9a-f]{64}$'), -- the exact profile photo a photo check belongs to
  age_hold     boolean NOT NULL DEFAULT false,                                          -- evidence says under 18: kept out of everything that involves other members
  shown        boolean NOT NULL DEFAULT true,                                           -- the owner may hide the public indicator
  verified_at  timestamptz, expires_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, dimension),
  CONSTRAINT photo_verified_needs_photo CHECK (dimension <> 'photo' OR status <> 'verified' OR (photo_sha256 IS NOT NULL AND method IN ('live_photo','live_photo_review') AND verified_at IS NOT NULL AND expires_at IS NOT NULL)),
  CONSTRAINT age_verified_needs_review CHECK (dimension <> 'age' OR status <> 'verified' OR (method = 'document_review' AND verified_at IS NOT NULL AND NOT age_hold)),
  CONSTRAINT age_hold_is_about_age CHECK (NOT age_hold OR dimension = 'age')
);
CREATE INDEX trust_checks_hold_idx ON trust_checks (user_id) WHERE age_hold;

-- "verified" can only follow work in progress, never a first insert, an earlier refusal or a finished state.
CREATE FUNCTION wcim_trust_check_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'verified' AND (TG_OP = 'INSERT' OR (OLD.status <> 'verified' AND OLD.status NOT IN ('processing','under_review'))) THEN
    RAISE EXCEPTION 'a check cannot become verified from here' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'verified' AND NEW.status = 'verified' AND NEW.photo_sha256 IS DISTINCT FROM OLD.photo_sha256 THEN
    RAISE EXCEPTION 'a verified check cannot move to another photo' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trust_checks_guard BEFORE INSERT OR UPDATE ON trust_checks FOR EACH ROW EXECUTE FUNCTION wcim_trust_check_guard();

-- A live session: the order of movements is secret, revealed one at a time, and each can be answered once. The pictures themselves stay in the server's memory.
CREATE TABLE live_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose       text NOT NULL CHECK (purpose IN ('photo','document')),
  case_id       uuid,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','processing','passed','failed','expired','cancelled')),
  steps         text[] NOT NULL CHECK (array_length(steps, 1) BETWEEN 4 AND 6 AND steps <@ ARRAY['straight','left','right','closer']::text[]),
  step          int NOT NULL DEFAULT 0 CHECK (step >= 0),
  photo_sha256  text CHECK (photo_sha256 IS NULL OR photo_sha256 ~ '^[0-9a-f]{64}$'),
  frame_hashes  text[] NOT NULL DEFAULT '{}',   -- SHA-256 of each picture, to refuse the same file twice
  result_code   text CHECK (result_code IS NULL OR result_code ~ '^[a-z0-9_]{3,40}$'),
  score         real,                            -- how alike the two faces were (0 to 1); not a face print
  step_deadline timestamptz NOT NULL, expires_at timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  CONSTRAINT live_passed_needs_all_steps CHECK (status NOT IN ('processing','passed') OR step = array_length(steps, 1))
);
CREATE UNIQUE INDEX live_sessions_one_open ON live_sessions (user_id) WHERE status IN ('open','processing');
CREATE INDEX live_sessions_user_idx ON live_sessions (user_id, created_at DESC);
CREATE INDEX live_sessions_frames_idx ON live_sessions USING gin (frame_hashes);

CREATE TABLE review_cases (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('photo','document')),
  status        text NOT NULL CHECK (status IN ('capturing','processing','under_review','needs_action','approved','rejected','cancelled','expired')),
  doc_type      text CHECK (doc_type IS NULL OR doc_type IN ('passport','national_id')),
  wants_identity boolean NOT NULL DEFAULT false,
  photo_sha256  text CHECK (photo_sha256 IS NULL OR photo_sha256 ~ '^[0-9a-f]{64}$'),
  sealed_name   bytea, name_iv bytea, name_tag bytea, key_version int,
  report        jsonb NOT NULL DEFAULT '{}'::jsonb,  -- yes/no results and codes only
  reason_code   text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z0-9_]{3,40}$'),
  appeal_note   text CHECK (appeal_note IS NULL OR length(appeal_note) BETWEEN 10 AND 500),
  escalated     boolean NOT NULL DEFAULT false,
  reviewer_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  previous_reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  consent_version text NOT NULL CHECK (consent_version ~ '^[a-z0-9._-]{1,24}$'),
  created_at    timestamptz NOT NULL DEFAULT now(), submitted_at timestamptz, decided_at timestamptz,
  delete_images_at timestamptz NOT NULL,
  CONSTRAINT case_document_has_type CHECK (kind <> 'document' OR doc_type IS NOT NULL)
);
CREATE UNIQUE INDEX review_cases_one_open ON review_cases (user_id, kind) WHERE status IN ('capturing','processing','under_review');
CREATE INDEX review_cases_queue_idx ON review_cases (submitted_at) WHERE status = 'under_review';
ALTER TABLE live_sessions ADD CONSTRAINT live_sessions_case_fk FOREIGN KEY (case_id) REFERENCES review_cases(id) ON DELETE CASCADE;

CREATE TABLE case_files (
  case_id     uuid NOT NULL REFERENCES review_cases(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('document','document_back','selfie')),
  blob        bytea NOT NULL CHECK (octet_length(blob) BETWEEN 100 AND 1500000), iv bytea NOT NULL CHECK (octet_length(iv) = 12), tag bytea NOT NULL CHECK (octet_length(tag) = 16),
  key_version int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (case_id, kind)
);
-- Whatever ends a case also ends its images and the typed name. In the database, so that no code path can forget it.
CREATE FUNCTION wcim_case_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
CREATE TRIGGER review_cases_closed BEFORE UPDATE ON review_cases FOR EACH ROW EXECUTE FUNCTION wcim_case_closed();

-- Keyed one-way fingerprint of a document (HMAC, key outside the database), to notice one document on two accounts.
CREATE TABLE document_prints (
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  approved boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (fingerprint, user_id)
);
CREATE UNIQUE INDEX document_prints_one_approved ON document_prints (fingerprint) WHERE approved;
-- Picture hashes of profile photos that went through a check. They recognise the same picture, not a person.
CREATE TABLE photo_prints (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'), dhash bit(64) NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX photo_prints_sha_idx ON photo_prints (sha256);

-- Reasons for a person to look. Never a verdict, never shown to members, never names the other account.
CREATE TABLE integrity_signals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('same_photo_file','similar_photo','document_on_other_account','repeated_failures','replayed_picture','photo_changed_after_check','virtual_camera')),
  n int NOT NULL DEFAULT 1, first_at timestamptz NOT NULL DEFAULT now(), last_at timestamptz NOT NULL DEFAULT now(),
  seen_by uuid REFERENCES users(id) ON DELETE SET NULL, seen_at timestamptz
);
CREATE UNIQUE INDEX integrity_signals_open ON integrity_signals (user_id, kind) WHERE seen_at IS NULL;

-- Self-declared, optional, hidden unless the person shows it. Not a check, and nothing reads it as one.
CREATE TABLE profile_gender (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, value text NOT NULL CHECK (value IN ('man','woman','self_described','not_said')),
  self_text text CHECK (self_text IS NULL OR length(btrim(self_text)) BETWEEN 1 AND 40), shown boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gender_text_only_when_described CHECK ((value = 'self_described') = (self_text IS NOT NULL)));

-- History covers the two new dimensions.
ALTER TABLE verification_events DROP CONSTRAINT verification_events_dimension_check;
ALTER TABLE verification_events ADD CONSTRAINT verification_events_dimension_check CHECK (dimension IN ('contact','identity','affiliation','photo','age'));

-- Identity by document photo and live selfie has its own method and its own list of what was looked at. It never claims a live meeting.
ALTER TABLE identity_checks DROP CONSTRAINT identity_checks_method_check;
ALTER TABLE identity_checks ADD CONSTRAINT identity_checks_method_check CHECK (method IN ('live_video_document_check','in_person_document_check','external_provider','document_photo_review'));
ALTER TABLE identity_checks DROP CONSTRAINT identity_verified_has_evidence;
ALTER TABLE identity_checks ADD CONSTRAINT identity_verified_has_evidence CHECK (status <> 'verified' OR (
  method IS NOT NULL AND verified_at IS NOT NULL AND expires_at IS NOT NULL AND verified_name IS NOT NULL
  AND CASE WHEN method = 'document_photo_review' THEN checks @> ARRAY['document_photo_reviewed','selfie_matches_document','name_matches_profile']::text[]
           ELSE checks @> ARRAY['document_viewed_live','person_matches_document','name_matches_profile']::text[] END));

-- A new or removed profile photo ends the photo check that belonged to the old one. The API strips metadata before saving, so the same picture saved again keeps the same bytes and the check.
CREATE FUNCTION wcim_photo_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE uid uuid := COALESCE(NEW.user_id, OLD.user_id); now_sha text := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE encode(sha256(NEW.image), 'hex') END; was record;
BEGIN
  SELECT status, photo_sha256, verified_at INTO was FROM trust_checks WHERE user_id = uid AND dimension = 'photo' FOR UPDATE;
  IF FOUND AND was.photo_sha256 IS NOT NULL AND was.photo_sha256 IS DISTINCT FROM now_sha AND was.status IN ('verified','under_review','processing') THEN
    UPDATE trust_checks SET status = 'expired', reason_code = 'photo_changed', updated_at = now() WHERE user_id = uid AND dimension = 'photo';
    UPDATE review_cases SET status = 'cancelled', reason_code = 'photo_changed', decided_at = now() WHERE user_id = uid AND kind = 'photo' AND status IN ('capturing','processing','under_review');
    INSERT INTO verification_events (user_id, dimension, event, from_status, to_status, actor_id, reason_code) VALUES (uid, 'photo', 'photo_changed', was.status, 'expired', NULL, 'photo_changed');
    IF was.status = 'verified' AND was.verified_at > now() - interval '24 hours' THEN
      INSERT INTO integrity_signals (user_id, kind) VALUES (uid, 'photo_changed_after_check') ON CONFLICT (user_id, kind) WHERE seen_at IS NULL DO UPDATE SET n = integrity_signals.n + 1, last_at = now();
    END IF;
  END IF;
  RETURN NULL;
END $$;
-- An account being deleted removes its photo through a cascade: the rows above are going too, so nothing is written then.
CREATE TRIGGER user_avatars_photo_changed AFTER INSERT OR UPDATE OF image ON user_avatars FOR EACH ROW EXECUTE FUNCTION wcim_photo_changed();
CREATE TRIGGER user_avatars_photo_removed AFTER DELETE ON user_avatars FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION wcim_photo_changed();

-- News about a check, and "a case is waiting" for reviewers. The notice itself says nothing about the result.
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined','check_decided','check_waiting'));

-- Under 18: one place decides, and every screen, search, path and request already asks it.
CREATE FUNCTION wcim_age_held(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM trust_checks t WHERE t.user_id = u AND t.dimension = 'age' AND t.age_hold) $$;
CREATE OR REPLACE FUNCTION wcim_has_restriction(u uuid, kinds text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM account_restrictions a WHERE a.user_id = u AND a.kind = ANY(kinds) AND a.lifted_at IS NULL AND (a.ends_at IS NULL OR a.ends_at > now()))
      OR (kinds && ARRAY['restrict_profile','suspend_introductions','suspend_temporary']::text[] AND wcim_age_held(u))
$$;

-- Supabase: the Data API must never reach these. Row level security on, no policies, no rights for its public roles.
DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['trust_checks','live_sessions','review_cases','case_files','document_prints','photo_prints','integrity_signals','profile_gender'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', t, r); END IF;
    END LOOP;
  END LOOP;
END $$;
