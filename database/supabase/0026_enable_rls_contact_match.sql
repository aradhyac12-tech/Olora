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
