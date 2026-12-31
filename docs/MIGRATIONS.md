# Migration inventory (authoritative: current through 0066)

Source of truth is the folder `database/migrations/`: **46 forward migrations**, 0001 to 0054 (some numbers are unused), every one with a `.down.sql`. Generated from the folder on 2026-12-17; older documents that name a latest migration below 0053 are out of date.

## Safe order of work (production)
1. **Back up** the database (Supabase: Database > Backups, or `pg_dump`). Do not continue without a restore point you have checked exists.
2. Run `database/migration-state.sql` (read-only) and note which rows say `false`.
3. Apply ONLY the missing forward files, in numeric order, on a **staging copy first**. Never run a `.down.sql` on staging or production.
4. For each table-creating migration, also apply its `database/supabase/*.sql` RLS file (see the list below), then run `database/supabase/audit_rls.sql` (expect zero rows).
5. Re-run `migration-state.sql`; every row must say `true`. Then deploy the API. `/readyz` now answers 503 (reason `schema`) while a required object is missing, and the start-up log names the missing migration.
6. **Rollback:** restore the backup. The `.down.sql` files exist for the local test harness and a rehearsal on a throwaway copy; several delete data. Because every migration here only adds objects or tightens constraints, the API of the previous release keeps working against the newer schema, so rolling back the *code* is normally enough.

## Before deploying OLOra Bridge (added 2027-01-01)
Back up, then apply `database/migrations/0066_bridge.sql` once in the Supabase SQL editor (it needs 0001 to 0065 applied). It closes its seven tables to the public key itself; no RLS file. Then deploy the API, then the web. The API answers 503 on `/readyz` (reason `schema`) while anything of 0066 is missing. **Not applied to any live database by this session.**

## Is the live database ready for Trust v2? (added 2026-12-27)
Yes, as the owner reported after running the check on 2026-12-27: every row true, 104 of 104 tables closed. Nothing below has to be done now, 0029 included. It stays here for a new database and for later migrations.

Run `database/check-trust-v2.sql` in the Supabase SQL editor. It is read-only. Every row must say `true`; a row that says `false` names the file to apply. If files are missing: back up, then one at a time, in this order, each as one run: `0063_chip_updates.sql`, `0064_more_documents.sql`, `0065_picture_source.sql`, and last `database/supabase/0029_enable_rls_all_public.sql` (closes every table to Supabase's public key; safe to run again). 0063 and 0064 need 0061 and 0062; 0065 needs 0058 and 0059. Running one of the three twice stops with "already exists" and changes nothing.

**Before 0029: which user does the API connect as?** Look at `DATABASE_URL` on Render, without copying it anywhere: the user name stands after `//` and before the next `.` or `:`. It must own the tables or have BYPASSRLS, otherwise the API reads no rows once row level security is on, and nothing in the log says why. `check-trust-v2.sql` has one row for this, for the user `postgres`; for another name, write it in the line `api(u)` first. If that row says `false`, do not run 0029: make that user the owner, or connect as the owner, first. After 0029, open the app once and check that your own profile still shows; to undo, run `ALTER TABLE <name> DISABLE ROW LEVEL SECURITY` for the table concerned (its rights for the public key stay revoked).

**After 0029:** a new function can be run only by the role that made it. A later migration that adds a function for `olora_scan_worker` must grant it by name.

## 0065 picture source
Adds `source`, `facts` and `received_at` to `case_files`. Existing pictures keep NULL ("not recorded"). No new table, index or policy: row level security and the revoked rights of the table stay. The rollback drops the three columns and keeps every picture. Without it the document check is not offered (before 2026-12-27: sending a document failed).

## 0064 more documents
Driving licence, residence permit and travel document; the issuing country; codes made from a document are removed when its case ends. Existing results stay.

## 0063 chip updates
Remembers when the server last fetched the official certificate lists.

## 0062 document tilt
Tilted document pictures and cancelled signing certificates (`chip_crl`, `chip_revoked`).

## 0061 passport chip
Public country certificates for passport chips (`chip_trust`, `chip_trust_lists`) and the signal `chip_changed`.

## 0060 app feedback
`app_feedback`: one star rating per member and bug reports, read by administrators only. Also removes the birth date code of a verification case when the case ends.

## 0059 live person
Adds the result "live person" beside "photo", up to three live pictures and a note for a reviewer, and lets a new profile photo end only the match. Run after 0058. The API shows the new page only when both are applied.

## 0058 trust checks
Photo and age checks, live sessions, review cases with encrypted pictures, signals, self-declared gender (8 tables, row level security included in the file), a new method for `identity_checks`, two notices, and `wcim_has_restriction` now also answers for an account whose document says "under 18". Additive: no existing row changes. Until it is applied the app shows the old Verification page. Rollback (`.down.sql`) deletes photo and age results and ends identities reviewed from a document photo.

## 0057 notification channels
Adds `notification_prefs.email_updates` and `email_key` (unsubscribe), `notification_outbox.email_delivery`, the table `email_suppressions` (hashes only, RLS on, no policies) and three community events. Additive. Until it is applied the API runs normally, but email choices cannot be saved and community events are not sent.

## 0056 route estimates
Creates `route_estimates` (request_id, band, score). Written when an introduction request is created; used only to calibrate the weights in `apps/api/src/strength/model.ts` later. Not shown to anyone. Rollback drops the table.

## 0055 discoverable by default
Everyone active with a username becomes discoverable (profiles stay locked until connected), except people whose own audit record shows they switched it off. Column defaults are true. Down: restores nothing destructive.

## 0054 university directory
Adds directory columns to `institutions` (and makes institution names unique per country, not globally), the tables `directory_sources`, `directory_import_runs`, `directory_import_rejects`, `directory_review`, `directory_submissions`, `profile_universities` (all with RLS on and no policies), and copies existing `education_records` into `profile_universities` without any verification state. It drops nothing. Down: removes only what it added. See `docs/UNIVERSITY_DIRECTORY.md`.

## What changes for people (read before 0039 and 0053)
- 0039 made people findable by default but left every existing private or ambiguous account private (with a one-time notice). Nobody was exposed silently.
- 0053 turns introductions-through-me on for everyone who never said no (consent record `introduction_requests` with granted = false stays off) and adds connection-request notices. It exposes no profile or contact data.
- 0052 marks every existing notification as skipped for email, so nobody receives old history.

## Inventory
| # | Migration | Down script | First line of its comment |
|---|---|---|---|
| 0001 | `graph_core` | yes | 0001_graph_core.sql — UNVERIFIED until run against real PostgreSQL (see database/README.md) |
| 0002 | `introductions` | yes | 0002_introductions.sql — introduction requests, idempotency, append-only audit, transactional outbox. |
| 0003 | `auth` | yes | 0003_auth.sql — password credentials and revocable server-side sessions. Depends on 0001_graph_core (users). |
| 0004 | `oauth_identities` | yes | 0004_oauth_identities.sql — links an external identity (Supabase Auth subject) to a local user. Depends on 000 |
| 0006 | `relationship_lifecycle` | yes | 0006_relationship_lifecycle.sql — Slice 4: relationship invitations, lifecycle guards, blocking safety, report |
| 0008 | `usernames_instagram` | yes | 0008_usernames_instagram.sql — usernames, verified Instagram identities, and REMOVAL of the invitation-link sy |
| 0010 | `trust_visibility` | yes | 0010_trust_visibility.sql |
| 0011 | `trust_network` | yes | 0011_trust_network.sql — Slice 5.3: verification dimensions, institutions & affiliations, communities, imperso |
| 0013 | `avatar_uploads` | yes | 0013_avatar_uploads.sql — profile photos uploaded from the device, replacing user-typed picture links. Depends |
| 0015 | `policy_and_inbox` | yes | 0015_policy_and_inbox.sql — recorded acceptance of the terms (with an 18+ confirmation) and a read mark for in |
| 0017 | `admin_contacts` | yes | 0017_admin_contacts.sql — an optional contact number, visible only to its owner and Olora's administrators. De |
| 0019 | `account_security` | yes | 0019_account_security.sql — one-time codes used BEFORE sign-in (new account, forgotten password) and passkeys. |
| 0021 | `people_finding` | yes | 0021_people_finding.sql — two opt-in ways to be found: by someone's address book (matched on confirmed email o |
| 0022 | `engagement` | yes | 0022_engagement.sql — what an introduction is for, and what a person chooses to publish so others can find the |
| 0023 | `notification_prefs` | yes | 0023_notification_prefs.sql — one honest setting for the in-app Updates list. Requests that need a person's an |
| 0024 | `phone_verification` | yes | 0024_phone_verification.sql — a one-time code can prove a member controls the contact number they gave. Depend |
| 0025 | `telegram_links` | yes | 0025_telegram_links.sql — a one-time link that lets a member confirm their number by sharing their Telegram co |
| 0026 | `telegram_links_unique` | yes | 0026_telegram_links_unique.sql — a Telegram account can hold only one open link at a time, so a link cannot be |
| 0027 | `password_add_code` | yes | 0027_password_add_code.sql — a member who signed in without a password (for example with Google) can add one a |
| 0028 | `push_tokens` | yes | Phone push (FCM): one row per installed app. A token is only a delivery address; it carries no content and is  |
| 0029 | `recommendation_memory` | yes | Discovery memory, private to each person: who was suggested (so suggestions rotate instead of repeating) and w |
| 0030 | `app_releases` | yes | App releases: each Android app file (APK) an administrator uploaded, so installed apps can be told a newer one |
| 0031 | `contact_match_tokens` | yes | 0031_contact_match_tokens.sql — contact matching on server-keyed, versioned, indexed tokens instead of a full  |
| 0032 | `push_outcome` | yes | Records what actually happened to a notification's phone push, so "pushed_at" is never read as "delivered". |
| 0033 | `directory_index` | yes | Ordered, paged browsing of everyone who is available (the Connections directory). An index only; no data chang |
| 0034 | `match_tokens_shared_values` | yes | 0034_match_tokens_shared_values.sql — several members may hold the same verified phone number, so a token is n |
| 0035 | `recommendation_feedback` | yes | 0035_recommendation_feedback.sql — private, reversible feedback on suggestions. Depends on 0029. |
| 0036 | `web_push` | yes | Browser push: one row per subscribed browser. The endpoint is only a delivery address; keys let the server enc |
| 0037 | `search_text_normalize` | yes | 0037_search_text_normalize.sql — whole-token matching for people search (Phase 2G). Replaces "LIKE '%word%'" ( |
| 0038 | `university_connect` | yes | 0038_university_connect.sql — University Connect: a structured institution directory, a user-authorised portal |
| 0039 | `discovery_defaults` | yes | 0039: people are findable by default, with one privacy switch; one central eligibility rule. |
| 0040 | `education_hierarchy` | yes | 0040: an education record's campus / faculty / department / programme must form a real chain inside ONE instit |
| 0041 | `evidence_single_use_grants` | yes | Evidence download grants become single-use and stored (hash only). A grant is consumed by one atomic UPDATE, s |
| 0042 | `education_hierarchy_fix` | yes | 0042: corrects 0040. The early return let a structural update skip validation when a parent was set to NULL wh |
| 0043 | `university_tables_rls` | yes | 0043: the university-verification tables (0038, 0041) are reached ONLY by the API's database role. Deny direct |
| 0044 | `evidence_scan_lifecycle` | yes | 0044: university evidence is QUARANTINED until a real scanner says otherwise, and scheduled jobs become observ |
| 0045 | `evidence_scan_metadata_guard` | yes | 0045 (forward-only fix on top of 0044, which may already be applied): the scan guard now protects EVERY scanne |
| 0046 | `evidence_scan_claim_and_worker_role` | yes | 0046 (forward-only; 0044 and 0045 are untouched): scan claim ownership, internal rejection reasons, and a real |
| 0047 | `evidence_scan_events_append_only` | yes | The scan history is an audit trail: nothing may edit or erase a row. Mirrors verification_reviews (0038). |
| 0048 | `tap_exchange` | yes | OLOra Tap: a short-lived, single-use, explicitly started in-person exchange between two members. |
| 0049 | `myedu_portal_url` | yes | The MyEDU portal address moved: https://myedu.oshsu.kg/#/ (the old myedu2 address no longer works). |
| 0050 | `identity_verification` | yes | 0050: document-free identity verification (legal name, date of birth, 18+). OLOra never stores a credential nu |
| 0051 | `idv_provider_session` | yes | Didit session id for an identity attempt: lets the provider's webhook find the attempt. Not personal data. |
| 0052 | `email_delivery` | yes | Email delivery on the existing notification outbox (no second outbox). |
| 0053 | `connections_and_introductions` | yes | 0053: connection-request notifications, and one relationship-level introduction permission. |
| 0066 | `bridge` | no (new tables) | Private conversations and activity plans (`docs/OLORA_BRIDGE.md`). Apply by hand BEFORE the new API is deployed. Turns row level security on for its own tables. Rollback `0066_bridge.down.sql` deletes all conversations. |

## Supabase RLS files (apply after the matching migration)
`0005_enable_rls.sql`, `0007_enable_rls_slice4.sql`, `0009_enable_rls_slice5.sql`, `0012_enable_rls_slice53.sql`, `0014_enable_rls_avatars.sql`, `0016_enable_rls_policy.sql`, `0018_enable_rls_contacts.sql`, `0020_enable_rls_security.sql`, `0022_enable_rls_telegram.sql`, `0023_enable_rls_push.sql`, `0024_enable_rls_recommendations.sql`, `0025_enable_rls_app_releases.sql`, `0026_enable_rls_contact_match.sql`, `0027_enable_rls_university.sql`, `audit_rls.sql`

## Required configuration the migrations assume
`DATABASE_URL` (session pooler), `EVIDENCE_ENCRYPTION_KEY` (never regenerate), `ADMIN_EMAILS`, and for the objects added since 0048: `APP_BASE_URL`, `EMAIL_FROM`, `RESEND_API_KEY` (mail), `IDENTITY_MANUAL_REVIEW` (manual identity review), `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (app file uploads).

## Gap found by this inventory: row level security on 0048 and 0050 tables
`tap_exchanges`, `idv_attempts` and `idv_result_nonces` were created without row level security and had no file in `database/supabase/`. On Supabase that can leave them readable through the Data API. Apply `database/supabase/0028_enable_rls_tap_idv.sql`, then run `audit_rls.sql` (expect zero rows). Not verified against a live Supabase project.
