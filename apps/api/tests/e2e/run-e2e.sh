#!/usr/bin/env bash
# Browser e2e. Needs: PostgreSQL (DATABASE_URL, an EMPTY throwaway database), psql, Playwright + Chromium
# (npm i -D playwright && npx playwright install chromium). Exit 3 = NOT RUN (never a pass). Screenshots land in $E2E_SHOTS (default ./e2e-shots).
set -u
cd "$(dirname "$0")/../../../.."
export DATABASE_URL="${DATABASE_URL:-postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test}"
command -v psql >/dev/null 2>&1 || { echo "NOT RUN: psql not found"; exit 3; }
psql "$DATABASE_URL" -X -q -c 'select 1' >/dev/null 2>&1 || { echo "NOT RUN: PostgreSQL not reachable"; exit 3; }
node -e "require('playwright')" 2>/dev/null || { echo "NOT RUN: playwright not installed"; exit 3; }
M=database/migrations; PORT="${E2E_PORT:-4173}"; TMP="$(mktemp -d)"; SHOTS="${E2E_SHOTS:-./e2e-shots}"; SRV=""
UP="0001_graph_core 0002_introductions 0003_auth 0004_oauth_identities 0006_relationship_lifecycle 0008_usernames_instagram 0010_trust_visibility 0011_trust_network 0013_avatar_uploads 0015_policy_and_inbox 0017_admin_contacts 0019_account_security 0021_people_finding 0022_engagement 0023_notification_prefs 0024_phone_verification 0025_telegram_links 0026_telegram_links_unique 0027_password_add_code 0028_push_tokens 0029_recommendation_memory 0030_app_releases 0031_contact_match_tokens 0032_push_outcome 0033_directory_index 0034_match_tokens_shared_values 0035_recommendation_feedback 0036_web_push"
down() { for m in $(echo $UP | tr ' ' '\n' | tac); do psql "$DATABASE_URL" -X -q -f $M/$m.down.sql >/dev/null 2>&1; done; }
trap '[ -n "$SRV" ] && kill $SRV 2>/dev/null; down; rm -rf "$TMP"' EXIT
down
for m in $UP; do psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -f $M/$m.sql >/dev/null || { echo "FAILED: migration $m"; exit 1; }; done
cp -r web "$TMP/web"
echo "window.APP_CONFIG={\"apiBase\":\"http://localhost:$PORT\",\"supabaseUrl\":\"\",\"supabaseAnonKey\":\"\",\"appScheme\":\"olora\",\"passwordSignup\":true,\"publicUrl\":\"http://localhost:$PORT/\"};" > "$TMP/web/config.js"
eval "$(node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log('export VAPID_PUBLIC_KEY='+c.getPublicKey('base64url')+' VAPID_PRIVATE_KEY='+c.getPrivateKey('base64url')+' VAPID_SUBJECT=mailto:test@example.invalid')")"  # throwaway test keys, never stored
SESSION_COOKIE=on node apps/api/tests/e2e/e2eServer.ts "$TMP/web" "$PORT" & SRV=$!
for _ in $(seq 1 50); do curl -sf "http://localhost:$PORT/healthz" >/dev/null && break; sleep 0.3; done
curl -sf "http://localhost:$PORT/healthz" >/dev/null || { echo "FAILED: test server did not start"; exit 1; }
status=0
for t in signin nav onboard access session directory xss contacts relationships trust orb notices speed polish gestures admin update ux engage setup home notif cookie; do
  if [ "$t" = cookie ]; then sed -i.bak2 's/"passwordSignup":true,/"passwordSignup":true,"cookieSession":true,/' "$TMP/web/config.js"; fi
  if [ "$t" = speed ]; then # offline launch is switched on only for this journey, with the service worker filled in as the build does it
    sed -i.bak 's/"passwordSignup":true,/"passwordSignup":true,"offline":true,/' "$TMP/web/config.js" && node scripts/offline-shell.mjs "$TMP/web" || { echo "FAILED: offline shell"; status=1; break; }
  fi
  node apps/api/tests/e2e/$t.e2e.mjs x "http://localhost:$PORT" "$SHOTS" || { status=1; break; }
done
exit $status
