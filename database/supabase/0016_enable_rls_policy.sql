-- Supabase only. Apply AFTER database/migrations/0015_policy_and_inbox.sql.
-- RLS on + no policies: only the API (table owner) can read or write acceptances.
ALTER TABLE policy_acceptances ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON policy_acceptances FROM %I', r); END IF;
  END LOOP;
END $$;
