-- READ-ONLY audit of a live Supabase/Postgres database. Run in the SQL editor of the project your API uses. Changes nothing.
-- Every query should return zero rows unless the comment says otherwise. Paste the results back to review them; do not paste credentials.

-- 1. Tables in public WITHOUT row-level security (expected: none)
SELECT c.relname AS table_without_rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity ORDER BY 1;

-- 2. Tables where the browser-facing roles (anon, authenticated, PUBLIC) hold ANY privilege (expected: none; only the API's owner role should)
SELECT table_name, grantee, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
  FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated', 'PUBLIC') GROUP BY 1, 2 ORDER BY 1, 2;

-- 3. Policies that would let those roles in (expected: none; the API connects as the owner and does its own authorisation)
SELECT schemaname, tablename, policyname, roles, cmd, qual FROM pg_policies WHERE schemaname = 'public' ORDER BY 2, 3;

-- 4. Sensitive tables, one by one: RLS on, nothing granted to the browser roles (expected: rls = true, no grants)
SELECT c.relname, c.relrowsecurity AS rls,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_read, has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_can_read
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relname IN ('users','sessions','auth_sessions','password_resets','verification_codes','contact_verifications','user_contacts','contact_match_tokens','contact_match_usage',
       'people_finding','nearby_presence','notification_outbox','device_tokens','identity_checks','blocks','relationships','introduction_requests','telegram_links','webauthn_credentials')
 ORDER BY 1;

-- 5. Functions callable by the browser roles (expected: none of ours; wcim_* and contact_* functions should not be executable by anon/authenticated)
SELECT p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND (p.proname LIKE 'wcim\_%' OR p.proname LIKE 'contact\_%')
   AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE')) ORDER BY 1;

-- 6. Views that bypass RLS (expected: none readable by anon/authenticated)
SELECT c.relname AS view_name, has_table_privilege('anon', c.oid, 'SELECT') AS anon_can_read, has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_can_read
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'v'
   AND (has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('authenticated', c.oid, 'SELECT'));

-- 7. Deletion cascades from users: tables that reference users WITHOUT ON DELETE CASCADE (review each; some are intentional audit records)
SELECT conrelid::regclass AS table_name, conname, CASE confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END AS on_delete
  FROM pg_constraint WHERE contype = 'f' AND confrelid = 'public.users'::regclass AND confdeltype <> 'c' ORDER BY 1;

-- 8. Migrations present (expected: the column and tables below exist)
SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'people_finding' AND column_name = 'by_phone') AS m0031_by_phone,
       to_regclass('public.contact_match_tokens') IS NOT NULL AS m0031_tokens,
       EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'notification_outbox' AND column_name = 'push_outcome') AS m0032_push_outcome,
       to_regclass('public.users_directory_idx') IS NOT NULL AS m0033_directory_index,
       NOT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'contact_match_tokens_lookup' AND indexdef ILIKE '%UNIQUE%') AS m0034_shared_values;
