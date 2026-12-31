-- Olora: bring a database up to migrations 0031, 0032 and 0033 (+ Supabase RLS 0026). Safe to run more than once.
-- Paste into the Supabase SQL editor (project used by your API) and run. Needs migrations 0001-0030 already applied.
BEGIN;
DO $check$ BEGIN
  IF to_regclass('public.people_finding') IS NULL OR to_regclass('public.user_contacts') IS NULL OR to_regclass('public.contact_verifications') IS NULL THEN
    RAISE EXCEPTION 'migrations before 0031 are missing (people_finding / user_contacts / contact_verifications): apply 0001-0030 first';
  END IF;
END $check$;
-- 0031
DO $apply$ BEGIN
  IF to_regclass('public.contact_match_tokens') IS NULL THEN
    EXECUTE $m31$-- 0031_contact_match_tokens.sql — contact matching on server-keyed, versioned, indexed tokens instead of a full scan over unsalted SHA-256 of every user's email.
-- Depends on 0011 (contact_verifications), 0021 (people_finding), 0024 (user_contacts.verified_at).
--  * token = HMAC-SHA256(secret key of that version, channel || ':' || sha256hex(normalised value)), computed ONLY by the API. The key never reaches the database or a phone.
--  * One row per (member, channel, key version). A lookup is one unique index probe per submitted value.
--  * Rows disappear with the member (ON DELETE CASCADE) and whenever the verified value changes (triggers below). Rows of retired key versions are swept by the API.

CREATE TABLE contact_match_tokens (
  user_id     uuid     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel     text     NOT NULL CHECK (channel IN ('email','phone')),
  key_version smallint NOT NULL CHECK (key_version > 0),
  token       bytea    NOT NULL CHECK (octet_length(token) = 32),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel, key_version)
);
CREATE UNIQUE INDEX contact_match_tokens_lookup ON contact_match_tokens (channel, key_version, token);

-- Per-member daily ceilings for matching, kept as counts only (no values).
CREATE TABLE contact_match_usage (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day      date NOT NULL DEFAULT current_date,
  hashes   integer NOT NULL DEFAULT 0 CHECK (hashes >= 0),
  matched  integer NOT NULL DEFAULT 0 CHECK (matched >= 0),
  PRIMARY KEY (user_id, day)
);

-- Phone matching is a second, separate opt-in. Off until the member turns it on.
ALTER TABLE people_finding ADD COLUMN by_phone boolean NOT NULL DEFAULT false;

-- A changed or removed verified value must stop matching at once.
CREATE FUNCTION contact_drop_match_tokens() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid; ch text;
BEGIN
  IF TG_TABLE_NAME = 'contact_verifications' THEN uid := COALESCE(NEW.user_id, OLD.user_id); ch := 'email';
  ELSIF TG_TABLE_NAME = 'user_contacts' THEN uid := COALESCE(NEW.user_id, OLD.user_id); ch := 'phone';
  ELSE uid := COALESCE(NEW.id, OLD.id); ch := 'email'; END IF;
  DELETE FROM contact_match_tokens WHERE user_id = uid AND channel = ch;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER contact_verifications_drop_tokens AFTER INSERT OR UPDATE OR DELETE ON contact_verifications FOR EACH ROW EXECUTE FUNCTION contact_drop_match_tokens();
CREATE TRIGGER user_contacts_drop_tokens AFTER INSERT OR UPDATE OR DELETE ON user_contacts FOR EACH ROW EXECUTE FUNCTION contact_drop_match_tokens();
CREATE TRIGGER users_email_drop_tokens AFTER UPDATE OF email ON users FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION contact_drop_match_tokens();

$m31$;
  END IF;
END $apply$;
-- 0032
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS push_outcome text CHECK (push_outcome IN ('sent','no_device','failed'));
-- 0033
CREATE INDEX IF NOT EXISTS users_directory_idx ON users (lower(display_name), id) WHERE discoverable AND account_status = 'active' AND username IS NOT NULL;
-- Supabase 0026 (row-level security for the new tables)
-- Supabase only. Apply AFTER database/migrations/0031_contact_match_tokens.sql.
-- RLS on, no policies, and no grants for the Data API roles: only the API (table owner) can read or write matching tokens.
ALTER TABLE contact_match_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE contact_match_tokens FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE contact_match_tokens FROM %I', r); END IF;
  END LOOP;
END $$;
ALTER TABLE contact_match_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE contact_match_usage FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE contact_match_usage FROM %I', r); END IF;
  END LOOP;
END $$;

-- 0034 and 0035 (idempotent)
DROP INDEX IF EXISTS contact_match_tokens_lookup;
CREATE INDEX IF NOT EXISTS contact_match_tokens_lookup ON contact_match_tokens (channel, key_version, token, user_id);
-- 0035_recommendation_feedback.sql — private, reversible feedback on suggestions. Depends on 0029.
-- Nothing here is ever shown to, or sent to, the person the feedback is about. Every effect expires (see the service), so one accidental tap never hides someone for good.

CREATE TABLE IF NOT EXISTS recommendation_feedback (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('relevant','not_relevant','know_them','not_interested','hide')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, other_user_id), CHECK (user_id <> other_user_id)
);
-- "Show fewer suggestions of this kind": the reason kinds the person wants less of.
CREATE TABLE IF NOT EXISTS recommendation_preferences (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  fewer      text[] NOT NULL DEFAULT '{}' CHECK (cardinality(fewer) <= 8 AND fewer <@ ARRAY['interest','skill','help','headline','background','path','community']),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE recommendation_feedback ENABLE ROW LEVEL SECURITY; ALTER TABLE recommendation_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE recommendation_feedback, recommendation_preferences FROM PUBLIC;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE recommendation_feedback, recommendation_preferences FROM %I', r); END IF; END LOOP; END $$;
COMMIT;
-- Check: all four should be true
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='people_finding' AND column_name='by_phone') AS by_phone,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='notification_outbox' AND column_name='push_outcome') AS push_outcome,
       to_regclass('public.contact_match_tokens') IS NOT NULL AS tokens,
       to_regclass('public.recommendation_feedback') IS NOT NULL AS feedback;
