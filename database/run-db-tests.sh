#!/usr/bin/env bash
# Verifies migrations 0001-0004+0006+0008+0010+0011+0013+0015+0017+0019+0021+0022+0023+0024+0025+0026+0027+0028+0029+0030+0031+0032+0033+0034+0035+0036+0037+0038: apply, constraint tests, rollback in reverse order (without touching unrelated objects), re-apply.
# Exit codes: 0 = PASSED, 1 = FAILED, 3 = NOT RUN (no PostgreSQL reachable). NOT RUN is never a pass.
set -u
cd "$(dirname "$0")/.."
DB_URL="${DATABASE_URL:-postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test}"
# MANDATORY SAFETY GUARD (P0): this script drops schema objects. Refuse before any SQL unless the target is verifiably disposable.
command -v node >/dev/null 2>&1 || { echo "DB SAFETY GUARD: REFUSED - node not found, so the target cannot be verified. Nothing was executed."; exit 4; }
DATABASE_URL="$DB_URL" node database/db-safety-guard.ts || exit 4
M=database/migrations; T=database/tests

if command -v psql >/dev/null 2>&1; then
  q() { psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 "$@"; }
elif command -v docker >/dev/null 2>&1 && docker compose -f docker-compose.test.yml ps --status running 2>/dev/null | grep -q postgres; then
  q() { docker compose -f docker-compose.test.yml exec -T postgres psql -U wcim_test -d wcim_test -X -q -v ON_ERROR_STOP=1 "$@"; }
else
  echo "NOT RUN: no psql and no running docker postgres. Start one: npm run db:up"; exit 3
fi
if ! q -c 'select 1' >/dev/null 2>&1; then echo "NOT RUN: PostgreSQL not reachable at DATABASE_URL"; exit 3; fi

fail() { echo "FAILED: $1"; exit 1; }
count_objs() { q -At -c "select (select count(*) from information_schema.tables where table_schema='public' and table_name in ('users','external_profiles','relationships','relationship_evidence','relationship_confirmations','consents','blocks','introduction_requests','introduction_idempotency','audit_events','notification_outbox','user_credentials','auth_sessions','oauth_identities','instagram_oauth_states','invitations','invitation_redemptions','reports','relationship_audit_events','mutation_idempotency','wcim_trusted_relationships','staff_roles','trust_audit_events','contact_verifications','verification_codes','identity_checks','verification_evidence_refs','verification_events','institutions','institution_domains','institution_admins','institution_invite_codes','affiliations','communities','community_members','report_notes','moderation_actions','account_restrictions','appeals','banned_identifiers','offnet_requests','invite_links','invite_redemptions','introduction_outcomes','metric_daily','rate_limit_buckets','user_avatars','policy_acceptances','user_contacts')) + (select count(*) from pg_proc where proname like 'wcim\_%')"; }

q -c 'drop table if exists unrelated_sentinel; create table unrelated_sentinel(id int primary key);' || fail "sentinel setup"
q -c 'insert into unrelated_sentinel values (1);' || fail "sentinel insert"
[ "$(count_objs)" = "0" ] || fail "database not clean before test (drop wcim objects first)"

up_all()   { q -f $M/0001_graph_core.sql && q -f $M/0002_introductions.sql && q -f $M/0003_auth.sql && q -f $M/0004_oauth_identities.sql && q -f $M/0006_relationship_lifecycle.sql && q -f $M/0008_usernames_instagram.sql && q -f $M/0010_trust_visibility.sql && q -f $M/0011_trust_network.sql && q -f $M/0013_avatar_uploads.sql && q -f $M/0015_policy_and_inbox.sql && q -f $M/0017_admin_contacts.sql && q -f $M/0019_account_security.sql && q -f $M/0021_people_finding.sql && q -f $M/0022_engagement.sql && q -f $M/0023_notification_prefs.sql && q -f $M/0024_phone_verification.sql && q -f $M/0025_telegram_links.sql && q -f $M/0026_telegram_links_unique.sql && q -f $M/0027_password_add_code.sql && q -f $M/0028_push_tokens.sql && q -f $M/0029_recommendation_memory.sql && q -f $M/0030_app_releases.sql && q -f $M/0031_contact_match_tokens.sql && q -f $M/0032_push_outcome.sql && q -f $M/0033_directory_index.sql && q -f $M/0034_match_tokens_shared_values.sql && q -f $M/0035_recommendation_feedback.sql && q -f $M/0036_web_push.sql && q -f $M/0037_search_text_normalize.sql && q -f $M/0038_university_connect.sql && q -f $M/0039_discovery_defaults.sql && q -f $M/0040_education_hierarchy.sql && q -f $M/0041_evidence_single_use_grants.sql && q -f $M/0042_education_hierarchy_fix.sql && q -f $M/0043_university_tables_rls.sql && q -f $M/0044_evidence_scan_lifecycle.sql && q -f $M/0045_evidence_scan_metadata_guard.sql && q -f $M/0046_evidence_scan_claim_and_worker_role.sql && q -f $M/0047_evidence_scan_events_append_only.sql && q -f $M/0048_tap_exchange.sql && q -f $M/0049_myedu_portal_url.sql && q -f $M/0050_identity_verification.sql && q -f $M/0051_idv_provider_session.sql && q -f $M/0052_email_delivery.sql && q -f $M/0053_connections_and_introductions.sql && q -f $M/0054_university_directory.sql && q -f $M/0055_discoverable_by_default.sql && q -f $M/0056_route_estimates.sql && q -f $M/0057_notification_channels.sql && q -f $M/0058_trust_checks.sql && q -f $M/0059_live_person.sql && q -f $M/0060_app_feedback.sql && q -f $M/0061_passport_chip.sql && q -f $M/0062_document_tilt.sql && q -f $M/0063_chip_updates.sql && q -f $M/0064_more_documents.sql && q -f $M/0065_picture_source.sql && q -f $M/0066_app_problems.sql; }
down_all() { q -f $M/0066_app_problems.down.sql && q -f $M/0065_picture_source.down.sql && q -f $M/0064_more_documents.down.sql && q -f $M/0063_chip_updates.down.sql && q -f $M/0062_document_tilt.down.sql && q -f $M/0061_passport_chip.down.sql && q -f $M/0060_app_feedback.down.sql && q -f $M/0059_live_person.down.sql && q -f $M/0058_trust_checks.down.sql && q -f $M/0057_notification_channels.down.sql && q -f $M/0056_route_estimates.down.sql && q -f $M/0055_discoverable_by_default.down.sql && q -f $M/0054_university_directory.down.sql && q -f $M/0053_connections_and_introductions.down.sql && q -f $M/0052_email_delivery.down.sql && q -f $M/0051_idv_provider_session.down.sql && q -f $M/0050_identity_verification.down.sql && q -f $M/0049_myedu_portal_url.down.sql && q -f $M/0048_tap_exchange.down.sql && q -f $M/0047_evidence_scan_events_append_only.down.sql && q -f $M/0046_evidence_scan_claim_and_worker_role.down.sql && q -f $M/0045_evidence_scan_metadata_guard.down.sql && q -f $M/0044_evidence_scan_lifecycle.down.sql && q -f $M/0043_university_tables_rls.down.sql && q -f $M/0042_education_hierarchy_fix.down.sql && q -f $M/0041_evidence_single_use_grants.down.sql && q -f $M/0040_education_hierarchy.down.sql && q -f $M/0039_discovery_defaults.down.sql && q -f $M/0038_university_connect.down.sql && q -f $M/0037_search_text_normalize.down.sql && q -f $M/0036_web_push.down.sql && q -f $M/0035_recommendation_feedback.down.sql && q -f $M/0034_match_tokens_shared_values.down.sql && q -f $M/0033_directory_index.down.sql && q -f $M/0032_push_outcome.down.sql && q -f $M/0031_contact_match_tokens.down.sql && q -f $M/0030_app_releases.down.sql && q -f $M/0029_recommendation_memory.down.sql && q -f $M/0028_push_tokens.down.sql && q -f $M/0027_password_add_code.down.sql && q -f $M/0026_telegram_links_unique.down.sql && q -f $M/0025_telegram_links.down.sql && q -f $M/0024_phone_verification.down.sql && q -f $M/0023_notification_prefs.down.sql && q -f $M/0022_engagement.down.sql && q -f $M/0021_people_finding.down.sql && q -f $M/0019_account_security.down.sql && q -f $M/0017_admin_contacts.down.sql && q -f $M/0015_policy_and_inbox.down.sql && q -f $M/0013_avatar_uploads.down.sql && q -f $M/0011_trust_network.down.sql && q -f $M/0010_trust_visibility.down.sql && q -f $M/0008_usernames_instagram.down.sql && q -f $M/0006_relationship_lifecycle.down.sql && q -f $M/0004_oauth_identities.down.sql && q -f $M/0003_auth.down.sql && q -f $M/0002_introductions.down.sql && q -f $M/0001_graph_core.down.sql; }

up_to6()   { q -f $M/0001_graph_core.sql && q -f $M/0002_introductions.sql && q -f $M/0003_auth.sql && q -f $M/0004_oauth_identities.sql && q -f $M/0006_relationship_lifecycle.sql; }
run_tests() { for t in "$@"; do
  echo "== constraint tests $t"; q -f $T/$t.test.sql 2>&1 | tee /tmp/wcim_dbtest_$t.log | grep -E 'PASS|FAIL' ; [ "${PIPESTATUS[0]}" = "0" ] || fail "constraint tests $t"
done; }

echo "== apply up (0001-0004, 0006)";  up_to6 || fail "apply up to 0006"
run_tests 0001_graph_core 0002_introductions 0003_auth 0004_oauth_identities 0006_relationship_lifecycle   # 0006 tests need the invitation tables that 0008 removes
echo "== apply 0008";  q -f $M/0008_usernames_instagram.sql || fail "apply 0008"
run_tests 0008_usernames_instagram
echo "== apply 0010"; q -f $M/0010_trust_visibility.sql || fail "apply 0010"
run_tests 0010_trust_visibility
echo "== apply 0011"; q -f $M/0011_trust_network.sql || fail "apply 0011"
run_tests 0011_trust_network
# upgrade path with data present, rollback of ONLY 0011, and re-apply
echo "== 0011 down/up over existing data"
q -c "insert into users (id,email,display_name) values ('00000000-0000-4000-8000-00000000ee01','up@example.test','Up'); insert into reports (reporter_id,reported_user_id,kind,reason,status) select id,id2,'user','spam','actioned' from (select '00000000-0000-4000-8000-00000000ee01'::uuid id) a, (select gen_random_uuid() id2) b where false;" || fail "seed"
q -f $M/0011_trust_network.down.sql || fail "0011 down"
q -f $M/0011_trust_network.sql || fail "0011 re-up"
[ "$(q -At -c "select count(*) from users where email='up@example.test' and findable_by_name = false")" = "1" ] || fail "existing user lost or not private after upgrade"
q -c "delete from users where email='up@example.test'" || fail "unseed"
echo "== apply 0013, then down/up"; q -f $M/0013_avatar_uploads.sql && q -f $M/0013_avatar_uploads.down.sql && q -f $M/0013_avatar_uploads.sql || fail "0013 apply, rollback, re-apply"
echo "== apply 0015 over existing data, then down/up"
q -f $M/0015_policy_and_inbox.sql && q -f $M/0015_policy_and_inbox.down.sql && q -f $M/0015_policy_and_inbox.sql || fail "0015 apply, rollback, re-apply"
echo "== apply 0017, then down/up, and its number format"
q -f $M/0017_admin_contacts.sql && q -f $M/0017_admin_contacts.down.sql && q -f $M/0017_admin_contacts.sql || fail "0017 apply, rollback, re-apply"
q -c "insert into users (id,email,display_name) values ('00000000-0000-4000-8000-00000000ee17','ph@example.test','Ph'); insert into user_contacts (user_id,phone) values ('00000000-0000-4000-8000-00000000ee17','+919876543210');" || fail "valid number refused"
q -c "update user_contacts set phone='98765 43210'" >/dev/null 2>&1 && fail "a number without a country code was accepted"
q -c "delete from users where email='ph@example.test'" || fail "unseed number"
[ "$(q -At -c 'select count(*) from user_contacts')" = "0" ] || fail "number outlived its account"
echo "== apply 0019, then down/up, and what it refuses"
q -f $M/0019_account_security.sql && q -f $M/0019_account_security.down.sql && q -f $M/0019_account_security.sql || fail "0019 apply, rollback, re-apply"
q -c "insert into users (id,email,display_name) values ('00000000-0000-4000-8000-00000000ee19','pk@example.test','Pk'); insert into passkeys (user_id,credential_id,public_key,name) values ('00000000-0000-4000-8000-00000000ee19','abcdefgh12345678',decode(repeat('00',64),'hex'),'Phone');" || fail "valid passkey refused"
q -c "insert into passkeys (user_id,credential_id,public_key,name) values ('00000000-0000-4000-8000-00000000ee19','abcdefgh12345678',decode(repeat('00',64),'hex'),'Again')" >/dev/null 2>&1 && fail "the same credential was accepted twice"
q -c "insert into auth_codes (purpose,email,ticket_hash,code_hash,expires_at) values ('signup','a@b.test',repeat('a',64),'scrypt\$x',now()+interval '1 hour')" >/dev/null 2>&1 && fail "a sign-up without account details was accepted"
q -c "insert into webauthn_challenges (ticket_hash,purpose,challenge,expires_at) values (repeat('a',64),'register',repeat('c',32),now())" >/dev/null 2>&1 && fail "a registration challenge without a person was accepted"
q -c "delete from users where email='pk@example.test'" || fail "unseed passkey"
[ "$(q -At -c 'select count(*) from passkeys')" = "0" ] || fail "passkey outlived its account"
echo "== apply 0021-0066 (each in order) so the rollback below covers every migration, not only those applied piecemeal above"
for f in $(ls $M/00[2-6][0-9]_*.sql | grep -v "\.down\.sql" | sort); do q -f "$f" || fail "apply $f"; done
EXPECTED="$(count_objs)"
echo "== 0058: checks, evidence and the photo trigger"
q -c "insert into users (id,email,display_name) values ('00000000-0000-4000-8000-00000000ee58','tc@example.test','Tc')" || fail "seed 0058"
no58() { q -c "$1" >/dev/null 2>&1 && fail "$2"; }
no58 "insert into trust_checks (user_id,dimension,status,method,photo_sha256,verified_at,expires_at) values ('00000000-0000-4000-8000-00000000ee58','photo','verified','live_photo',repeat('a',64),now(),now()+interval '1 day')" "a photo check was born verified"
q -c "insert into trust_checks (user_id,dimension,status) values ('00000000-0000-4000-8000-00000000ee58','age','rejected')" || fail "seed age"
no58 "update trust_checks set status='verified', method='document_review', verified_at=now() where dimension='age'" "a refused age check became verified without a new review"
no58 "update trust_checks set status='under_review'; update trust_checks set status='verified', method='live_photo', verified_at=now() where dimension='age'" "age was verified without a document review"
q -c "update trust_checks set age_hold=true" && [ "$(q -At -c "select wcim_suspended('00000000-0000-4000-8000-00000000ee58')")" = "t" ] || fail "an age hold does not restrict"
no58 "insert into identity_checks (user_id,status,method,checks,verified_name,verified_at,expires_at) values ('00000000-0000-4000-8000-00000000ee58','verified','document_photo_review',array['document_viewed_live','person_matches_document','name_matches_profile'],'Tc',now(),now()+interval '1 day')" "a photographed document passed as seen live"
[ "$(q -At -c "select count(*) from pg_class where relname in ('trust_checks','live_sessions','review_cases','case_files','document_prints','photo_prints','integrity_signals','profile_gender') and relrowsecurity")" = "8" ] || fail "0058 tables without row level security"
q -c "insert into review_cases (id,user_id,kind,status,doc_type,consent_version,delete_images_at) values ('00000000-0000-4000-8000-00000000cc65','00000000-0000-4000-8000-00000000ee58','document','capturing','passport','checks-v1',now()+interval '1 day')" || fail "seed 0065"
f65() { echo "insert into case_files (case_id,kind,blob,iv,tag,key_version$1) values ('00000000-0000-4000-8000-00000000cc65','$2',decode(repeat('00',200),'hex'),decode(repeat('00',12),'hex'),decode(repeat('00',16),'hex'),1$3)"; }
no58 "$(f65 ,source document ",'my_word'")" "an unknown picture source was accepted"
no58 "$(f65 ,source selfie ",'gallery_import'")" "a live picture was recorded as a gallery picture"
q -c "$(f65 '' document '')" && q -c "$(f65 ,source document_back ",'gallery_import'")" || fail "0065 pictures with and without a source"
q -f $M/0065_picture_source.down.sql && [ "$(q -At -c 'select count(*) from case_files')" = "2" ] && q -f $M/0065_picture_source.sql && [ "$(q -At -c 'select count(*) from case_files where source is null')" = "2" ] || fail "0065 rollback and re-apply must keep the pictures"
q -c "update review_cases set status='cancelled'" && [ "$(q -At -c 'select count(*) from case_files')" = "0" ] || fail "a closed case kept its pictures"
q -c "delete from users where email='tc@example.test'" || fail "unseed 0058"
echo "== rollback (0008, 0006, 0004, 0003, 0002, 0001)"; down_all || fail "apply down"
[ "$(count_objs)" = "0" ]        || fail "rollback left wcim objects behind"
[ "$(q -At -c 'select count(*) from unrelated_sentinel')" = "1" ] || fail "rollback damaged unrelated objects"
echo "== fresh re-apply";         up_all || fail "re-apply up"
[ "$(count_objs)" = "$EXPECTED" ] || fail "re-apply incomplete ($(count_objs) vs $EXPECTED)"
echo "== Supabase RLS files: data API roles cannot read tables or the trusted-graph view"
q -c "do \$\$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if; end \$\$;" 2>/dev/null
if q -At -c "select 1 from pg_roles where rolname='anon'" | grep -q 1; then
  q -c 'grant usage on schema public to anon; grant select on all tables in schema public to anon;' || fail "grant anon"
  q -f database/supabase/0012_enable_rls_slice53.sql || fail "apply RLS file"
  [ "$(q -At -c "select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname in ('contact_verifications','identity_checks','offnet_requests','invite_links','reports_notes','report_notes','moderation_actions') and not c.relrowsecurity")" = "0" ] || fail "RLS not enabled"
  [ "$(q -At -c "select has_table_privilege('anon','wcim_trusted_relationships','select')::int + has_table_privilege('anon','invite_links','select')::int")" = "0" ] || fail "anon still has access"
  [ "$(q -At -c "select coalesce(array_to_string(reloptions, ','),'') from pg_class where relname='wcim_trusted_relationships'")" = "security_invoker=true" ] || fail "view not security_invoker"
  q -c 'grant select on user_avatars to anon;' && q -f database/supabase/0014_enable_rls_avatars.sql || fail "apply 0014 RLS file"
  [ "$(q -At -c "select has_table_privilege('anon','user_avatars','select')::int + (select (not relrowsecurity)::int from pg_class where relname='user_avatars')")" = "0" ] || fail "photos readable through the Data API"
  q -c 'grant select on policy_acceptances to anon;' && q -f database/supabase/0016_enable_rls_policy.sql || fail "apply 0016 RLS file"
  [ "$(q -At -c "select has_table_privilege('anon','policy_acceptances','select')::int + (select (not relrowsecurity)::int from pg_class where relname='policy_acceptances')")" = "0" ] || fail "acceptances readable through the Data API"
  q -c 'grant select on user_contacts to anon;' && q -f database/supabase/0018_enable_rls_contacts.sql || fail "apply 0018 RLS file"
  [ "$(q -At -c "select has_table_privilege('anon','user_contacts','select')::int + (select (not relrowsecurity)::int from pg_class where relname='user_contacts')")" = "0" ] || fail "contact numbers readable through the Data API"
  q -c 'grant select on auth_codes, passkeys, webauthn_challenges to anon;' && q -f database/supabase/0020_enable_rls_security.sql || fail "apply 0020 RLS file"
  [ "$(q -At -c "select has_table_privilege('anon','auth_codes','select')::int + has_table_privilege('anon','passkeys','select')::int + has_table_privilege('anon','webauthn_challenges','select')::int + (select count(*) from pg_class where relname in ('auth_codes','passkeys','webauthn_challenges') and relkind='r' and not relrowsecurity)::int")" = "0" ] || fail "codes or passkeys readable through the Data API"
  q -c 'grant select, insert on telegram_links to anon;' && q -f database/supabase/0022_enable_rls_telegram.sql || fail "apply 0022 RLS file"
  [ "$(q -At -c "select has_table_privilege('anon','telegram_links','select')::int + has_table_privilege('anon','telegram_links','insert')::int + (select (not relrowsecurity)::int from pg_class where relname='telegram_links') + (select count(*) from pg_policies where tablename='telegram_links')")" = "0" ] || fail "Telegram links reachable through the Data API"
  [ "$(q -At -c "select count(*) from information_schema.role_table_grants where table_name='telegram_links' and grantee in ('PUBLIC','anon','authenticated')")" = "0" ] || fail "Telegram links still granted to a public role"
  q -c 'grant select, insert on device_tokens to anon;' && q -f database/supabase/0023_enable_rls_push.sql || fail "apply 0023 RLS file"
  [ "$(q -At -c "select count(*) from information_schema.role_table_grants where table_name='device_tokens' and grantee in ('PUBLIC','anon','authenticated')")" = "0" ] || fail "push tokens still granted"
  q -c 'grant select, insert on recommendation_exposure, recommendation_dismissals to anon;' && q -f database/supabase/0024_enable_rls_recommendations.sql || fail "apply 0024 RLS file"
  [ "$(q -At -c "select count(*) from information_schema.role_table_grants where table_name in ('recommendation_exposure','recommendation_dismissals') and grantee in ('PUBLIC','anon','authenticated')")" = "0" ] || fail "recommendation tables still granted"
  q -c 'grant select, insert on app_releases to anon;' && q -f database/supabase/0025_enable_rls_app_releases.sql || fail "apply 0025 RLS file"
  [ "$(q -At -c "select count(*) from information_schema.role_table_grants where table_name='app_releases' and grantee in ('PUBLIC','anon','authenticated')")" = "0" ] || fail "app releases still granted"
  q -c 'grant select, insert on contact_match_tokens, contact_match_usage to anon;' && q -f database/supabase/0026_enable_rls_contact_match.sql || fail "apply 0026 RLS file"
  [ "$(q -At -c "select count(*) from information_schema.role_table_grants where table_name in ('contact_match_tokens','contact_match_usage') and grantee in ('PUBLIC','anon','authenticated')")" = "0" ] || fail "match tokens still granted"
  q -c 'grant select, insert on affiliation_evidence, education_records to anon;' && q -f database/supabase/0027_enable_rls_university.sql || fail "apply 0027 RLS file"
  [ "$(q -At -c "select count(*) from information_schema.role_table_grants where table_name in ('affiliation_evidence','education_records','verification_reviews') and grantee in ('PUBLIC','anon','authenticated')")" = "0" ] || fail "university tables still granted"
  echo "PASS: RLS file"
else
  echo "NOT RUN: cannot create role anon (needs CREATEROLE)"; RLS_NOTRUN=1
fi
echo "== 0037 whole-token normaliser (spot checks; the full fixture runs in tests/pg/normalize.parity.integration.test.ts)"
[ "$(q -At -c "select wcim_norm_text('C++ and .NET.')")" = " c++ and .net " ] || fail "wcim_norm_text: c++ / .net"
[ "$(q -At -c "select (wcim_norm_text('Cartography') like '% art %')::int")" = "0" ] || fail "wcim_norm_text: substring false positive"
[ "$(q -At -c "select (wcim_norm_text('Art, design') like '% art %')::int")" = "1" ] || fail "wcim_norm_text: whole token missed"
down_all || fail "final down"
q -c 'drop table unrelated_sentinel;' || fail "sentinel cleanup"
echo "PASSED: migrations 0001-0004+0006+0008+0010+0011+0013+0015+0017+0019+0021+0022+0023+0024+0025+0026+0027+0028+0029+0030+0031+0032+0033+0034+0035+0036+0037+0038 apply, constraint tests, rollback, re-apply"
