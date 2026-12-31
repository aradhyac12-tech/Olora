#!/usr/bin/env bash
# Rehearse migration 0039 on legacy-shaped fixtures in a SCRATCH database (created and dropped here). Prints before/after per fixture.
set -u; cd "$(dirname "$0")/.."
BASE="${DATABASE_URL:-postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test}"
SCR="${BASE%/*}/wcim_rehearsal_0039"; ADM="${BASE%/*}/postgres"
psql "$BASE" -X -q -c 'drop database if exists wcim_rehearsal_0039' -c 'create database wcim_rehearsal_0039' || { echo "NOT RUN: cannot create scratch database"; exit 3; }
M=database/migrations
for f in $(ls $M/*.sql | grep -v '\.down\.sql' | sort | grep -v -E '/(0039|0040)_'); do psql "$SCR" -X -q -v ON_ERROR_STOP=1 -f $f >/dev/null 2>&1 || { echo "FAILED applying $f"; exit 1; }; done
psql "$SCR" -X -q -v ON_ERROR_STOP=1 -f database/rehearse-0039.fixtures.sql || { echo "FAILED fixtures"; exit 1; }
SNAP="select username, account_status, discoverable, findable_by_name, %s from users where username like 'fx_%%' order by username"
psql "$SCR" -X -A -F ' | ' -c "select username, account_status, discoverable, findable_by_name from users where username like 'fx_%' order by username" > /tmp/before.txt
psql "$SCR" -X -q -v ON_ERROR_STOP=1 -f $M/0039_discovery_defaults.sql || { echo "FAILED 0039 on fixtures"; exit 1; }
psql "$SCR" -X -A -F ' | ' -c "select username, account_status, discoverable, findable_by_name, discovery_notice_pending from users where username like 'fx_%' order by username" > /tmp/after.txt
echo "== BEFORE (username | status | discoverable | findable_by_name)"; cat /tmp/before.txt; echo "== AFTER (+ discovery_notice_pending)"; cat /tmp/after.txt
echo "== rows: before=$(grep -c fx_ /tmp/before.txt) after=$(grep -c fx_ /tmp/after.txt)"
psql "$SCR" -X -q -v ON_ERROR_STOP=1 -f $M/0039_discovery_defaults.down.sql && echo "== rollback (0039.down) ran cleanly" || echo "== rollback FAILED"
psql "$SCR" -X -q -v ON_ERROR_STOP=1 -f $M/0039_discovery_defaults.sql && echo "== re-apply after rollback ran cleanly (idempotent)"
psql "$BASE" -X -q -c 'drop database wcim_rehearsal_0039'
