-- READ-ONLY. Paste into the Supabase SQL editor to see whether the live database has everything Trust v2 needs. Changes nothing, reads no member's data, and shows only names of database objects.
-- Every row must say ok = true. Rows that say false come first, with the file that puts them right.
-- Look at one thing yourself first: the user name in the API's DATABASE_URL on Render. It is the part after "//" and before the next "." or ":", usually postgres.
-- If it is another name, write that name in the next line. Never paste the address itself here or anywhere else: it holds the password.
WITH api(u) AS (VALUES ('postgres')),
col(file, t, c) AS (VALUES
  ('0058_trust_checks','trust_checks','age_hold'), ('0058_trust_checks','case_files','key_version'), ('0058_trust_checks','document_prints','approved'), ('0058_trust_checks','live_sessions','frame_hashes'), ('0059_live_person','review_cases','member_note'),
  ('0060_app_feedback','app_feedback','stars'), ('0061_passport_chip','chip_trust','der'), ('0062_document_tilt','chip_crl','key_sha256'), ('0062_document_tilt','chip_revoked','serial'), ('0063_chip_updates','chip_updates','tried_at'),
  ('0064_more_documents','review_cases','issuing_country'), ('0065_picture_source','case_files','source'), ('0065_picture_source','case_files','facts'), ('0065_picture_source','case_files','received_at'), ('0066_app_problems','app_problems','fingerprint'), ('0066_app_problems','app_problem_reports','details')),
con(file, n, has) AS (VALUES
  ('0066_app_problems','outbox_requestless_events','app_problem'),
  ('0058_trust_checks','age_verified_needs_review','document_review'), ('0058_trust_checks','identity_checks_method_check','document_photo_review'), ('0058_trust_checks','outbox_requestless_events','check_waiting'), ('0059_live_person','trust_checks_dimension_check','live'),
  ('0061_passport_chip','integrity_signals_kind_check','chip_changed'), ('0062_document_tilt','case_files_kind_check','tilt_3'), ('0064_more_documents','review_cases_doc_type_check','travel_document'), ('0065_picture_source','case_files_source_check','gallery_import'), ('0065_picture_source','case_files_facts_check','1000')),
trg(file, n, says) AS (VALUES
  ('0064_more_documents','review_cases_closed','- ''dates'''), ('0058_trust_checks','trust_checks_guard','cannot become verified'), ('0058_trust_checks','user_avatars_photo_changed','photo_changed')),
r(file, what, ok) AS (
  SELECT 'migrations/' || file || '.sql', 'column ' || t || '.' || c, EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema = 'public' AND x.table_name = t AND x.column_name = c) FROM col
  UNION ALL SELECT 'migrations/' || file || '.sql', 'constraint ' || n, EXISTS (SELECT 1 FROM pg_constraint p WHERE p.connamespace = 'public'::regnamespace AND p.conname = n AND position(has IN pg_get_constraintdef(p.oid)) > 0) FROM con
  UNION ALL SELECT 'migrations/' || file || '.sql', 'trigger ' || n, EXISTS (SELECT 1 FROM pg_trigger g JOIN pg_proc f ON f.oid = g.tgfoid WHERE g.tgname = n AND NOT g.tgisinternal AND g.tgenabled <> 'D' AND position(says IN f.prosrc) > 0) FROM trg
  UNION ALL SELECT 'supabase/0029_enable_rls_all_public.sql', 'table ' || c.relname || ' is closed to the public key', c.relrowsecurity OR NOT (COALESCE(has_table_privilege(to_regrole('anon')::oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE'), false) OR COALESCE(has_table_privilege(to_regrole('authenticated')::oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE'), false))
    FROM pg_class c WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
  -- Row level security hides every row, without an error, from a user that neither owns the table nor may pass it by.
  UNION ALL SELECT 'STOP', 'user ' || u || ' (DATABASE_URL) can still read every table once 0029 has run', COALESCE((SELECT o.rolsuper OR o.rolbypassrls OR NOT EXISTS (
      SELECT 1 FROM pg_class c WHERE c.relkind IN ('r', 'p') AND c.relnamespace = 'public'::regnamespace AND (c.relforcerowsecurity OR NOT pg_has_role(o.oid, c.relowner, 'USAGE'))) FROM pg_roles o WHERE o.rolname = u), false) FROM api)
SELECT ok, what, CASE WHEN ok THEN '' WHEN file = 'STOP' THEN 'do not run 0029 yet: see docs/MIGRATIONS.md' ELSE 'database/' || file END AS apply FROM r ORDER BY ok, file, what;
