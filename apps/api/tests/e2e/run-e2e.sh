#!/usr/bin/env bash
# Browser e2e. Needs: PostgreSQL (DATABASE_URL, an EMPTY throwaway database), psql, Playwright + Chromium
# (npm i -D playwright && npx playwright install chromium). Exit 3 = NOT RUN (never a pass). Screenshots land in $E2E_SHOTS (default ./e2e-shots).
set -u
cd "$(dirname "$0")/../../../.."
export DATABASE_URL="${DATABASE_URL:-postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test}"
# MANDATORY SAFETY GUARD (P0): this script drops schema objects. Refuse before any SQL unless the target is verifiably disposable.
command -v node >/dev/null 2>&1 || { echo "DB SAFETY GUARD: REFUSED - node not found, so the target cannot be verified. Nothing was executed."; exit 4; }
DATABASE_URL="$DATABASE_URL" node database/db-safety-guard.ts || exit 4
command -v psql >/dev/null 2>&1 || { echo "NOT RUN: psql not found"; exit 3; }
psql "$DATABASE_URL" -X -q -c 'select 1' >/dev/null 2>&1 || { echo "NOT RUN: PostgreSQL not reachable"; exit 3; }
node -e "require('playwright')" 2>/dev/null || { echo "NOT RUN: playwright not installed"; exit 3; }
M=database/migrations; PORT="${E2E_PORT:-4173}"; TMP="$(mktemp -d)"; SHOTS="${E2E_SHOTS:-./e2e-shots}"; SRV=""
UP="0001_graph_core 0002_introductions 0003_auth 0004_oauth_identities 0006_relationship_lifecycle 0008_usernames_instagram 0010_trust_visibility 0011_trust_network 0013_avatar_uploads 0015_policy_and_inbox 0017_admin_contacts 0019_account_security 0021_people_finding 0022_engagement 0023_notification_prefs 0024_phone_verification 0025_telegram_links 0026_telegram_links_unique 0027_password_add_code 0028_push_tokens 0029_recommendation_memory 0030_app_releases 0031_contact_match_tokens 0032_push_outcome 0033_directory_index 0034_match_tokens_shared_values 0035_recommendation_feedback 0036_web_push 0037_search_text_normalize 0038_university_connect 0039_discovery_defaults 0040_education_hierarchy 0041_evidence_single_use_grants 0042_education_hierarchy_fix 0043_university_tables_rls 0044_evidence_scan_lifecycle 0045_evidence_scan_metadata_guard 0046_evidence_scan_claim_and_worker_role 0047_evidence_scan_events_append_only 0048_tap_exchange 0049_myedu_portal_url 0050_identity_verification 0051_idv_provider_session 0052_email_delivery 0053_connections_and_introductions 0054_university_directory 0055_discoverable_by_default 0056_route_estimates 0057_notification_channels 0058_trust_checks 0059_live_person 0060_app_feedback 0061_passport_chip 0062_document_tilt 0063_chip_updates 0064_more_documents 0065_picture_source 0066_app_problems"
down() { for m in $(echo $UP | tr ' ' '\n' | tac); do psql "$DATABASE_URL" -X -q -f $M/$m.down.sql >/dev/null 2>&1; done; }
trap '[ -n "$SRV" ] && kill $SRV 2>/dev/null; down; rm -rf "$TMP"' EXIT
down
for m in $UP; do psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f $M/$m.sql >/dev/null || { echo "FAILED: migration $m"; exit 1; }; done
cp -r web "$TMP/web"; cp node_modules/libphonenumber-js/bundle/libphonenumber-max.js "$TMP/web/phone-lib.js"
echo "window.APP_CONFIG={\"apiBase\":\"http://localhost:$PORT\",\"supabaseUrl\":\"\",\"supabaseAnonKey\":\"\",\"appScheme\":\"olora\",\"passwordSignup\":true,\"publicUrl\":\"http://localhost:$PORT/\"};" > "$TMP/web/config.js"
eval "$(node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log('export VAPID_PUBLIC_KEY='+c.getPublicKey('base64url')+' VAPID_PRIVATE_KEY='+c.getPrivateKey('base64url')+' VAPID_SUBJECT=mailto:test@example.invalid')")"  # throwaway test keys, never stored
E2E_EXTRA_ORIGINS="https://app.olora.localhost:${E2E_SPLIT_PORT:-8443}" SESSION_COOKIE=on node apps/api/tests/e2e/e2eServer.ts "$TMP/web" "$PORT" & SRV=$!
for _ in $(seq 1 50); do curl -sf "http://localhost:$PORT/healthz" >/dev/null && break; sleep 0.3; done
curl -sf "http://localhost:$PORT/healthz" >/dev/null || { echo "FAILED: test server did not start"; exit 1; }
status=0
ALL="constellation idv tap findbar profilegate thread load quality a11y a11y2 signin passkeystate nav onboard access session directory xss contacts relationships trust orb notices speed polish gestures admin update ux engage setup home notif cookie cookiesplit simple invite checks again wake health"
for t in ${E2E_ONLY:-$ALL}; do   # E2E_ONLY="session orb" reruns single journeys while debugging; CI always runs ALL
  if [ "$t" = cookie ]; then sed -i.bak2 's/"passwordSignup":true,/"passwordSignup":true,"cookieSession":true,/' "$TMP/web/config.js"; fi
  if [ "$t" = speed ]; then # offline launch is switched on only for this journey, with the service worker filled in as the build does it
    sed -i.bak 's/"passwordSignup":true,/"passwordSignup":true,"offline":true,/' "$TMP/web/config.js" && node scripts/offline-shell.mjs "$TMP/web" || { echo "FAILED: offline shell"; status=1; break; }
  fi
  node apps/api/tests/e2e/$t.e2e.mjs x "http://localhost:$PORT" "$SHOTS" || { status=1; echo "FAILED journey: $t"; PGPASSWORD=wcim_test_password psql -h localhost -p 55432 -U wcim_test -d wcim_test -Atc "SELECT 'db state: users='||(SELECT count(*) FROM users)||' institutions='||(SELECT count(*) FROM institutions)||' relationships='||(SELECT count(*) FROM relationships)" 2>/dev/null; break; }
done
exit $status
