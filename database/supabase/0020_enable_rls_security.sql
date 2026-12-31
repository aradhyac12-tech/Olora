-- Supabase only. Apply AFTER database/migrations/0019_account_security.sql.
-- RLS on + no policies: only the API (table owner) can read or write codes, passkeys and challenges.
ALTER TABLE auth_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE passkeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE webauthn_challenges ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON auth_codes, passkeys, webauthn_challenges FROM %I', r); END IF;
  END LOOP;
END $$;
