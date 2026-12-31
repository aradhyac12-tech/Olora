-- 0019_account_security.sql — one-time codes used BEFORE sign-in (new account, forgotten password) and passkeys. Depends on 0017.
BEGIN;

-- A row is one attempt by one browser: only the holder of the random ticket can use its code, so a second person starting the same
-- flow for the same address cannot replace the first person's pending password. No account exists until a code is confirmed.
CREATE TABLE auth_codes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose        text NOT NULL CHECK (purpose IN ('signup','reset')),
  email          text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  ticket_hash    text NOT NULL CHECK (ticket_hash ~ '^[0-9a-f]{64}$'),
  display_name   text CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 100),
  password_hash  text CHECK (password_hash IS NULL OR password_hash LIKE 'scrypt$%'),
  code_hash      text NOT NULL CHECK (code_hash LIKE 'scrypt$%'),
  -- true: nothing can succeed with this row (the address is already used, or has no password account). It answers like any other.
  decoy          boolean NOT NULL DEFAULT false,
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  sends          integer NOT NULL DEFAULT 1 CHECK (sends BETWEEN 1 AND 20),
  created_at     timestamptz NOT NULL DEFAULT now(),
  sent_at        timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  consumed_at    timestamptz,
  CONSTRAINT signup_has_account_details CHECK (purpose <> 'signup' OR (display_name IS NOT NULL AND password_hash IS NOT NULL))
);
CREATE UNIQUE INDEX auth_codes_ticket_uq ON auth_codes (ticket_hash);
CREATE INDEX auth_codes_email_idx ON auth_codes (email, purpose, created_at);

-- Passkeys. Only the public key is held; the private key never leaves the person's device or password manager.
CREATE TABLE passkeys (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id  text NOT NULL CHECK (credential_id ~ '^[A-Za-z0-9_-]+$' AND length(credential_id) BETWEEN 8 AND 1400),
  public_key     bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 32 AND 2048),
  counter        bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports     text[] NOT NULL DEFAULT '{}',
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  backed_up      boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz
);
CREATE UNIQUE INDEX passkeys_credential_uq ON passkeys (credential_id);
CREATE INDEX passkeys_user_idx ON passkeys (user_id, created_at);

-- Single-use challenges, five minutes.
CREATE TABLE webauthn_challenges (
  ticket_hash    text PRIMARY KEY CHECK (ticket_hash ~ '^[0-9a-f]{64}$'),
  purpose        text NOT NULL CHECK (purpose IN ('register','login')),
  user_id        uuid REFERENCES users(id) ON DELETE CASCADE,
  challenge      text NOT NULL CHECK (challenge ~ '^[A-Za-z0-9_-]{16,200}$'),
  expires_at     timestamptz NOT NULL,
  CONSTRAINT registration_belongs_to_someone CHECK ((purpose = 'register') = (user_id IS NOT NULL))
);

COMMIT;
