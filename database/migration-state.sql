-- READ-ONLY. Confirms which of the university / discovery migrations (0038-0045) are present on a live database. Changes nothing; safe on Supabase's SQL editor.
-- There is no schema_migrations table in this project, so state is read from the objects each migration creates. Every row should say present = true (or the stated value).
-- Rows that say false mean the migration (or its Supabase RLS step) has NOT been applied there. Never "fix" it by running a .down.sql.
SELECT m.migration, m.evidence, m.present FROM (VALUES
  ('0038 university_connect',        'table education_records exists',                                   to_regclass('public.education_records') IS NOT NULL),
  ('0039 discovery_defaults',        'column users.discovery_notice_pending exists',                     EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='discovery_notice_pending')),
  ('0040 education_hierarchy',       'trigger education_hierarchy on education_records',                 EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='education_hierarchy' AND NOT tgisinternal)),
  ('0041 evidence_single_use_grants','table evidence_download_grants exists',                            to_regclass('public.evidence_download_grants') IS NOT NULL),
  ('0042 education_hierarchy_fix',   'trigger function uses pg_trigger_depth() (the corrected body)',    COALESCE((SELECT prosrc LIKE '%pg_trigger_depth()%' FROM pg_proc WHERE proname='wcim_education_hierarchy' LIMIT 1), false)),
  ('0044 evidence_scan_lifecycle',   'evidence_scan_events and job_runs tables exist',                   (SELECT count(*) = 2 FROM pg_class WHERE relname IN ('evidence_scan_events','job_runs') AND relkind='r')),
  ('0045 evidence_scan_metadata_guard', 'guard function protects attempts / lease / version / signature too', COALESCE((SELECT prosrc LIKE '%scan_attempts may only count%' FROM pg_proc WHERE proname = 'wcim_evidence_scan_guard'), false)),
  ('0043 university_tables_rls',     'all 14 university tables have row level security ON',              (SELECT count(*) = 14 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relrowsecurity AND c.relname IN
      ('institution_aliases','institution_campuses','institution_faculties','institution_departments','institution_programmes','verification_providers','education_records','occupation_records','verification_sessions','affiliation_evidence','verification_reviews','verification_appeals','evidence_access_log','evidence_download_grants'))),
  ('0043 university_tables_rls',     'anon / authenticated / PUBLIC hold no privilege on them',          NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE table_schema='public' AND grantee IN ('anon','authenticated','PUBLIC') AND table_name IN
      ('institution_aliases','institution_campuses','institution_faculties','institution_departments','institution_programmes','verification_providers','education_records','occupation_records','verification_sessions','affiliation_evidence','verification_reviews','verification_appeals','evidence_access_log','evidence_download_grants')))
) AS m(migration, evidence, present);
-- Whole-database RLS check (expected: zero rows). Run the existing audit too: database/supabase/audit_rls.sql.
SELECT c.relname AS table_without_rls FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity ORDER BY 1;
