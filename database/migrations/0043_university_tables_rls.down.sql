DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['institution_aliases','institution_campuses','institution_faculties','institution_departments','institution_programmes','verification_providers',
    'education_records','occupation_records','verification_sessions','affiliation_evidence','verification_reviews','verification_appeals','evidence_access_log','evidence_download_grants'] LOOP
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', t);
  END LOOP; END $$;
