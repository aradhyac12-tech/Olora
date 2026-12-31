-- Supabase only. Read-only audit: run in the SQL editor. Expected result: zero rows.
-- Lists every ordinary table in schema public that either has row security off, or that anon / authenticated / PUBLIC can access.
SELECT c.relname AS table_name,
       c.relrowsecurity AS row_security_on,
       coalesce((SELECT string_agg(DISTINCT g.grantee, ', ') FROM information_schema.role_table_grants g
                 WHERE g.table_schema = 'public' AND g.table_name = c.relname AND g.grantee IN ('anon', 'authenticated', 'PUBLIC')), '') AS exposed_to,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  AND (NOT c.relrowsecurity
       OR EXISTS (SELECT 1 FROM information_schema.role_table_grants g
                  WHERE g.table_schema = 'public' AND g.table_name = c.relname AND g.grantee IN ('anon', 'authenticated', 'PUBLIC')))
ORDER BY c.relname;
