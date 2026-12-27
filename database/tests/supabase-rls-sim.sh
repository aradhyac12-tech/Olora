#!/usr/bin/env bash
# Gate 4-6: Supabase Data API exposure check on a Supabase-LIKE local database.
# Reproduces Supabase's browser roles (anon, authenticated) and its default privileges (new public tables are granted to them),
# applies every migration with each supabase/ file right after the migration it names, then the catch-all (supabase/*_enable_rls_all_public.sql),
# and FAILS if any public table lacks RLS or any table/sequence/function is reachable by anon/authenticated, or if a probe as anon succeeds.
# SKIP_CATCH_ALL=1 leaves the catch-all out, to show what is exposed without it (expected: FAILED while such tables exist).
# Exit: 0 PASSED, 1 FAILED, 3 NOT RUN (no PostgreSQL), 4 REFUSED by the safety guard.
set -u
cd "$(dirname "$0")/../.."
BASE="${DATABASE_URL:-postgres://wcim_test:wcim_test@localhost:55432/wcim_test}"
SIM="${BASE%/*}/$(basename "${BASE%%\?*}")_rlssim"
DATABASE_URL="$BASE" node database/db-safety-guard.ts || exit 4
DATABASE_URL="$SIM" node database/db-safety-guard.ts || exit 4
command -v psql >/dev/null || { echo "NOT RUN: psql missing"; exit 3; }
psql "$BASE" -X -q -c 'select 1' >/dev/null 2>&1 || { echo "NOT RUN: PostgreSQL not reachable"; exit 3; }
fail() { echo "SUPABASE RLS SIM: FAILED - $1"; exit 1; }
DB="$(basename "${SIM%%\?*}")"
psql "$BASE" -X -q -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$DB\"" -c "CREATE DATABASE \"$DB\"" || fail "create $DB (needs CREATEDB)"
psql "$BASE" -X -q -v ON_ERROR_STOP=1 -c "DO \$\$BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF; END\$\$" \
  -c "GRANT anon, authenticated TO CURRENT_USER" || fail "create Supabase roles"
q() { psql "$SIM" -X -q -v ON_ERROR_STOP=1 "$@"; }
q -c "GRANT USAGE ON SCHEMA public TO anon, authenticated" \
  -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated" \
  -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated" \
  -c "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated" || fail "Supabase-like defaults"
ORDER="$(python3 - <<'EOF'
import os, re
mig = sorted(f for f in os.listdir('database/migrations') if f.endswith('.sql') and '.down.' not in f)
after, last, final = {}, [], []
for f in sorted(os.listdir('database/supabase')):
    if f == 'audit_rls.sql' or not f.endswith('.sql'): continue
    if f.endswith('_enable_rls_all_public.sql'): final.append(f); continue
    m = re.search(r'AFTER\s+(?:database/)?(?:migrations/)?(\d{4}_[a-z0-9_]+\.sql)', open('database/supabase/' + f, encoding='utf8').read()[:600])
    if m and m.group(1) in mig: after.setdefault(m.group(1), []).append(f)
    else: last.append(f)   # no (or a stale) AFTER header: applied after all migrations
for m in mig:
    print('migrations/' + m)
    for s in after.get(m, []): print('supabase/' + s)
for s in last: print('supabase/' + s)
if not final: raise SystemExit('no supabase/*_enable_rls_all_public.sql')
if os.environ.get('SKIP_CATCH_ALL') != '1':
    for s in final: print('supabase/' + s)
EOF
)" || fail "order files"
for f in $ORDER; do q -f "database/$f" >/dev/null || fail "apply $f"; done
# Again, as after a later migration; and as on a database where 0046 ran before row level security was on, so that the worker has no policy on its two log tables.
[ "${SKIP_CATCH_ALL:-}" = "1" ] || q -c "DROP POLICY IF EXISTS wcim_scan_worker ON trust_audit_events" -c "DROP POLICY IF EXISTS wcim_scan_worker ON verification_events" || fail "worker policies"
[ "${SKIP_CATCH_ALL:-}" = "1" ] || for f in database/supabase/*_enable_rls_all_public.sql; do q -f "$f" >/dev/null || fail "apply $f a second time"; done
n() { psql "$SIM" -X -At -v ON_ERROR_STOP=1 -c "$1"; }
NORLS=$(n "SELECT string_agg(c.relname, ', ' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace WHERE s.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity")
[ -z "$NORLS" ] || fail "tables without RLS: $NORLS"
EXPOSED=$(n "SELECT string_agg(c.relname, ', ' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace WHERE s.nspname='public' AND c.relkind IN ('r','p','v','m')
  AND (has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))")
[ -z "$EXPOSED" ] || fail "reachable by anon/authenticated: $EXPOSED"
SEQ=$(n "SELECT string_agg(c.relname, ', ' ORDER BY c.relname) FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace WHERE s.nspname='public' AND c.relkind='S'
  AND (has_sequence_privilege('anon', c.oid, 'USAGE,SELECT,UPDATE') OR has_sequence_privilege('authenticated', c.oid, 'USAGE,SELECT,UPDATE'))")
[ -z "$SEQ" ] || fail "sequences usable by anon/authenticated: $SEQ"
FNS=$(n "SELECT string_agg(p.proname, ', ' ORDER BY p.proname) FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace WHERE s.nspname='public' AND (p.proname LIKE 'wcim\_%' OR p.proname LIKE 'contact\_%')
  AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))")
[ -z "$FNS" ] || fail "functions executable by anon/authenticated: $FNS"
POL=$(n "SELECT count(*) FROM pg_policies WHERE schemaname='public' AND roles && ARRAY['anon','authenticated','public']::name[]")
[ "$POL" = "0" ] || fail "unexpected policies for the Data API roles ($POL): the model is RLS on with NO policies for them"
for t in users nearby_presence people_finding contact_match_tokens auth_sessions; do
  psql "$SIM" -X -At -c "SET ROLE anon; SELECT 1 FROM $t LIMIT 1" >/dev/null 2>&1 && fail "probe: anon can read $t"
done
psql "$SIM" -X -At -c "SET ROLE anon; UPDATE people_finding SET by_contacts = true" >/dev/null 2>&1 && fail "probe: anon can write people_finding"
TABLES=$(n "SELECT count(*) FROM pg_class c JOIN pg_namespace s ON s.oid=c.relnamespace WHERE s.nspname='public' AND c.relkind='r'")
psql "$SIM" -X -At -c "CREATE TABLE zz_future_probe(x int)" >/dev/null || fail "probe table"
psql "$SIM" -X -At -c "SET ROLE anon; SELECT 1 FROM zz_future_probe" >/dev/null 2>&1 && fail "a table created after the catch-all is exposed by default"
psql "$SIM" -X -q -v ON_ERROR_STOP=1 -c "CREATE FUNCTION zz_future_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'" >/dev/null || fail "probe function"
for r in anon authenticated; do psql "$SIM" -X -At -c "SET ROLE $r; SELECT zz_future_fn()" >/dev/null 2>&1 && fail "a function created after the catch-all can be run by $r"; done
[ "$(n "SELECT zz_future_fn()")" = "1" ] || fail "the role that runs migrations cannot run its own new function"
# The evidence scan worker (0046) still writes its log lines, and still cannot read them.
q -c "INSERT INTO users(id, email, display_name) VALUES ('00000000-0000-4000-8000-000000000001','rls-sim@example.com','Probe')" || fail "probe member"
for i in "trust_audit_events(event_type, subject_type) VALUES ('scan_probe','evidence')" "verification_events(user_id, dimension, event, to_status) VALUES ('00000000-0000-4000-8000-000000000001','affiliation','scan_probe','rejected')"; do
  q -c "BEGIN" -c "SET LOCAL ROLE olora_scan_worker" -c "INSERT INTO $i" -c "ROLLBACK" || fail "the scan worker cannot write to ${i%%(*}"
done
psql "$SIM" -X -At -c "SET ROLE olora_scan_worker; SELECT 1 FROM trust_audit_events" >/dev/null 2>&1 && fail "the scan worker can read trust_audit_events"
psql "$BASE" -X -q -c "DROP DATABASE IF EXISTS \"$DB\"" >/dev/null 2>&1
echo "SUPABASE RLS SIM: PASSED ($TABLES tables: RLS on, nothing reachable by anon/authenticated; future tables and functions not exposed; scan worker keeps its log)"
