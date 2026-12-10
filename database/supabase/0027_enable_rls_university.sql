-- Supabase only. Apply AFTER database/migrations/0038_university_connect.sql.
-- RLS on, no policies, no grants for the Data API roles: evidence and education records are reachable only through the API (the table owner), which authorises every call itself.
DO $$
DECLARE t text; r text;
BEGIN
  FOREACH t IN ARRAY ARRAY['institution_aliases','institution_campuses','institution_faculties','institution_departments','institution_programmes','verification_providers','education_records','occupation_records','verification_sessions','affiliation_evidence','verification_reviews','verification_appeals','evidence_access_log'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', t, r); END IF;
    END LOOP;
  END LOOP;
END $$;
