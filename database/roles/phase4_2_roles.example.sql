-- EXAMPLE ONLY. Read docs/PHASE4_2_SCANNER_PRIVILEGES.md first. Run as an administrator on STAGING first, after migration 0046, with real passwords that you generate and keep in your secret store.
-- Never paste passwords into chat or commit them. Replace the <...> placeholders. This file changes nothing until you run it.
--
-- 1. A scan-worker login: its only role membership is olora_scan_worker (created by migration 0046).
CREATE ROLE olora_scan_login LOGIN PASSWORD '<generate-a-long-random-password>' NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB IN ROLE olora_scan_worker;
--
-- 2. An application login that is NOT the table owner and NOT a member of olora_scan_worker. The application needs ordinary DML on the tables it uses; it must not own them (an owner can
--    disable triggers and policies). Adjust to your hosting; on Supabase, keep migrations on the owner role and run the API as this role instead of `postgres`.
CREATE ROLE olora_app_login LOGIN PASSWORD '<generate-a-long-random-password>' NOSUPERUSER NOCREATEROLE NOCREATEDB;
GRANT USAGE ON SCHEMA public TO olora_app_login;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO olora_app_login;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO olora_app_login;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO olora_app_login;
-- The tables have row level security ON with no policy for this login, so it needs BYPASSRLS exactly as the Supabase `postgres` role has (the API enforces access in code). Set it only if you accept that:
-- ALTER ROLE olora_app_login BYPASSRLS;
--
-- 3. The migrating role was added to olora_scan_worker by migration 0046 (single-role compatibility). If it is also your app role, REMOVE it now:
-- REVOKE olora_scan_worker FROM <migrating_role>;   -- then the API refuses to call that separation "on" until `scan.privilege_separation_on` is logged.
--
-- 4. Verify (each must be false / not listed):
--    SELECT pg_has_role('olora_app_login', 'olora_scan_worker', 'member');          -- false
--    SELECT pg_has_role('olora_scan_login', 'olora_scan_worker', 'member');         -- true
--    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('olora_scan_login','olora_scan_worker');  -- false, false
