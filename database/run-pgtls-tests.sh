#!/usr/bin/env bash
# DATABASE_SSL=verify tests against a THROWAWAY TLS-enabled PostgreSQL started just for this run (own data directory, port 55433,
# two throwaway certificate authorities created with openssl). Needs: openssl, and the PostgreSQL server binaries (initdb, pg_ctl).
# Exit 3 = NOT RUN (never a pass). Nothing here touches DATABASE_URL.
set -u
cd "$(dirname "$0")/.."
for c in openssl; do command -v $c >/dev/null 2>&1 || { echo "NOT RUN: $c not found"; exit 3; }; done
BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
[ -x "$BIN/initdb" ] || { echo "NOT RUN: PostgreSQL server binaries not found (set PG_BIN)"; exit 3; }
T="$(mktemp -d)"; chmod 755 "$T"; PORT="${TLS_PG_PORT:-55433}"
RUN=""; [ "$(id -u)" = 0 ] && { id postgres >/dev/null 2>&1 || { echo "NOT RUN: running as root and no postgres user"; exit 3; }; RUN="su postgres -c"; }
sh_() { if [ -n "$RUN" ]; then $RUN "$*"; else sh -c "$*"; fi; }
cleanup() { sh_ "$BIN/pg_ctl -D $T/data stop -m immediate" >/dev/null 2>&1; rm -rf "$T"; }
trap cleanup EXIT
mk_ca() { openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/$1.key" -out "$T/$1.crt" -subj "/CN=olora-test-$1" -days 2 >/dev/null 2>&1; }
mk_ca ca; mk_ca other
openssl req -newkey rsa:2048 -nodes -keyout "$T/server.key" -out "$T/server.csr" -subj "/CN=localhost" >/dev/null 2>&1
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\n' > "$T/san.ext"
openssl x509 -req -in "$T/server.csr" -CA "$T/ca.crt" -CAkey "$T/ca.key" -CAcreateserial -out "$T/server.crt" -days 2 -extfile "$T/san.ext" >/dev/null 2>&1
chown -R postgres "$T" 2>/dev/null; chmod 600 "$T/server.key"
sh_ "$BIN/initdb -D $T/data -A trust -U tlsuser" >/dev/null 2>&1 || { echo "NOT RUN: initdb failed"; exit 3; }
sh_ "cp $T/server.crt $T/server.key $T/data/ && chmod 600 $T/data/server.key"
sh_ "$BIN/pg_ctl -D $T/data -o '-p $PORT -k $T -c ssl=on -c listen_addresses=127.0.0.1' -l $T/log -w start" >/dev/null 2>&1 || { echo "NOT RUN: TLS server did not start"; cat "$T/log" 2>/dev/null | tail -5; exit 3; }
TLS_TEST_URL="postgres://tlsuser@localhost:$PORT/postgres" TLS_TEST_CA_FILE="$T/ca.crt" TLS_TEST_OTHER_CA_FILE="$T/other.crt" node --test ${PG_REPORTER:+--test-reporter=$PG_REPORTER} apps/api/tests/pg/tls.integration.test.ts
