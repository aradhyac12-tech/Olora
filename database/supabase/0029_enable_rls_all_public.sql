-- Supabase only. Apply AFTER every file in database/migrations/ and every other file in database/supabase/. Idempotent: re-run it after any future migration.
-- Gate 4-6 finding: migrations 0027-0037 added tables with no matching supabase/ RLS file. With Supabase's default privileges
-- (new tables in public are granted to anon and authenticated) such tables are readable AND writable through the Data API with
-- the public anon key. Shown on a Supabase-like simulation: database/tests/supabase-rls-sim.sh.
--
-- Model (unchanged): RLS on, NO policies, no privileges for the Data API roles. Only the API, connecting as the table owner,
-- reads or writes, and it does its own authorisation. This file applies that model to EVERY table, view, sequence and wcim_/contact_
-- function in public instead of a hand-maintained list, and stops future objects from being exposed by default.
-- The evidence scan worker (0046) keeps exactly what it had: a function it could run only through PUBLIC is granted to it by name first, and
-- a table on which 0046 found row level security off (so made no policy for the worker) gets that same policy here.
--
-- BEFORE YOU RUN THIS on a live database: the user in the API's DATABASE_URL must own the tables or have BYPASSRLS. Any other user would read
-- no rows afterwards, without an error. How to look: docs/MIGRATIONS.md, "Is the live database ready for Trust v2?".
--
-- New functions: PostgreSQL lets everybody (PUBLIC) run a new function unless the role that creates it says otherwise. The last statement says so for the
-- role that runs this file. A later function meant for olora_scan_worker or another role then needs its own GRANT EXECUTE.
BEGIN;
DO $$
DECLARE t record; r text; w text; roles text[] := ARRAY['anon', 'authenticated'];
BEGIN
  FOR t IN SELECT c.oid::regclass AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t.rel);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', t.rel);
    FOREACH r IN ARRAY roles LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', t.rel, r); END IF;
    END LOOP;
  END LOOP;
  -- The worker's own policy, as 0046 writes it. It widens nothing: the worker can still do only what 0046 granted it.
  IF to_regrole('olora_scan_worker') IS NOT NULL THEN
    FOREACH w IN ARRAY ARRAY['affiliation_evidence', 'evidence_scan_events', 'evidence_download_grants', 'education_records', 'verification_events', 'trust_audit_events'] LOOP
      IF to_regclass('public.' || w) IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = w AND policyname = 'wcim_scan_worker') THEN
        EXECUTE format('CREATE POLICY wcim_scan_worker ON public.%I FOR ALL TO olora_scan_worker USING (true) WITH CHECK (true)', w);
      END IF;
    END LOOP;
  END IF;
  FOR t IN SELECT c.oid::regclass AS rel, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm', 'S') LOOP
    r := CASE WHEN t.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END;
    EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC', r, t.rel);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE format('REVOKE ALL ON %s %s FROM anon', r, t.rel); END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE format('REVOKE ALL ON %s %s FROM authenticated', r, t.rel); END IF;
  END LOOP;
  FOR t IN SELECT p.oid, p.oid::regprocedure AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.prokind = 'f' AND (p.proname LIKE 'wcim\_%' OR p.proname LIKE 'contact\_%') LOOP
    IF to_regrole('olora_scan_worker') IS NOT NULL AND has_function_privilege('olora_scan_worker', t.oid, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO olora_scan_worker', t.fn);
    END IF;
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', t.fn);
    FOREACH r IN ARRAY roles LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', t.fn, r); END IF;
    END LOOP;
  END LOOP;
  -- Future objects created by THIS role (the one that runs migrations) are not granted to the Data API roles.
  FOREACH r IN ARRAY roles LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
  -- Without IN SCHEMA on purpose: the right of PUBLIC is a database-wide default, and a per-schema REVOKE cannot take it away.
  ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
END $$;
COMMIT;
