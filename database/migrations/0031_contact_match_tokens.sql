-- 0031_contact_match_tokens.sql — contact matching on server-keyed, versioned, indexed tokens instead of a full scan over unsalted SHA-256 of every user's email.
-- Depends on 0011 (contact_verifications), 0021 (people_finding), 0024 (user_contacts.verified_at).
--  * token = HMAC-SHA256(secret key of that version, channel || ':' || sha256hex(normalised value)), computed ONLY by the API. The key never reaches the database or a phone.
--  * One row per (member, channel, key version). A lookup is one unique index probe per submitted value.
--  * Rows disappear with the member (ON DELETE CASCADE) and whenever the verified value changes (triggers below). Rows of retired key versions are swept by the API.
BEGIN;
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
COMMIT;
