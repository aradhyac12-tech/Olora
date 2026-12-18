-- Supabase only. Apply AFTER database/migrations/0030_app_releases.sql.
-- RLS on, no policies, and no grants for the Data API roles: only the API (table owner) can read or write app releases.
ALTER TABLE app_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_releases FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE app_releases FROM %I', r); END IF;
  END LOOP;
END $$;
