-- 0043: the university-verification tables (0038, 0041) are reached ONLY by the API's database role. Deny direct access through Supabase's
-- PostgREST roles: row level security ON with no policies (default deny) and no table privileges for anon/authenticated. The owner role the API uses is unaffected.
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['institution_aliases','institution_campuses','institution_faculties','institution_departments','institution_programmes','verification_providers',
    'education_records','occupation_records','verification_sessions','affiliation_evidence','verification_reviews','verification_appeals','evidence_access_log','evidence_download_grants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON %I FROM %I', t, r); END IF;
    END LOOP;
  END LOOP;
END $$;
