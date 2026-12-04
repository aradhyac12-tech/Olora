-- Supabase only. Apply AFTER database/migrations/0026_device_tokens_unique.sql (and 0025).
-- RLS on, no policies, and no grants for the Data API roles: only the API (table owner) can read or write push tokens.
ALTER TABLE device_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE device_tokens FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE device_tokens FROM %I', r); END IF;
  END LOOP;
END $$;
