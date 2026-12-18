-- Supabase only. Apply AFTER database/migrations/0017_admin_contacts.sql.
-- RLS on + no policies: only the API (table owner) can read or write contact numbers.
ALTER TABLE user_contacts ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON user_contacts FROM %I', r); END IF;
  END LOOP;
END $$;
