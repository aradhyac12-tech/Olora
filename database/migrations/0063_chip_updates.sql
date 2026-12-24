-- 0063: the server fetches the official certificate lists by itself. One row remembers the last try, so that a server that restarts often does not ask again and again.
CREATE TABLE chip_updates (one boolean PRIMARY KEY DEFAULT true CHECK (one), tried_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, result jsonb NOT NULL DEFAULT '{}'::jsonb);
ALTER TABLE chip_updates ENABLE ROW LEVEL SECURITY; -- no policy: only the API's own role reads it
-- Supabase gives its public roles rights on every new table. Row security already hides the rows; the rights go too, for all passport chip tables. Safe to run where they were already taken away.
DO $$ DECLARE r text; t text; BEGIN FOREACH t IN ARRAY ARRAY['chip_trust_lists','chip_trust','chip_crl','chip_revoked','chip_updates'] LOOP EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', t, r); END IF; END LOOP; END LOOP; END $$;
