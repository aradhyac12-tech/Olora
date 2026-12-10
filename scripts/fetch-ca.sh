#!/bin/sh
# Render build step: downloads the Supabase CA and writes it as PEM to supabase-ca.pem (used via NODE_EXTRA_CA_CERTS).
# Fails the build if no valid certificate is produced. Does not touch the database.
set -e
URL="https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt"
OUT="${1:-supabase-ca.pem}"
curl -fsS "$URL" -o /tmp/ca.raw
openssl x509 -inform der -in /tmp/ca.raw -out "$OUT" 2>/dev/null || openssl x509 -in /tmp/ca.raw -out "$OUT"
head -1 "$OUT"
grep -q 'BEGIN CERTIFICATE' "$OUT"
