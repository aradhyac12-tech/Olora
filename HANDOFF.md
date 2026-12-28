# UPDATE 2026-12-29 (the app reports its own failures) — newest, read first
- **What:** `web/health.js` starts before the application and catches errors, empty screens, freezes over 5 seconds, files that do not start and server errors (500). The new plugin `plugins/health` adds what Android knows: crashes, "not responding", closed for too little memory. Once a day it checks storage, graphics and start time. Reports are cleaned on the phone and again on the server, wait while offline, and go to `POST /v1/app/problems` (also without a sign-in).
- **Admin > App problems:** one entry per problem, with phone, steps, technical details, "Copy for Claude" and "Fixed", and the state of the server. Administrators get one notice per new problem (in the app, email, push). Details: docs/APP_PROBLEMS.md.
- **Owner: run `database/migrations/0066_app_problems.sql` once in the Supabase SQL editor.** Phone crashes need the next app file (new native part).
- NOT RUN: the Android part on a real phone.

# UPDATE 2026-12-28 (notices that can be checked, verification as four icons)
- **Why notices never arrived (found in the live server's request log, Dec 21 to Dec 28):** no phone and no browser ever called `/v1/devices/*`, so nothing was ever signed up to receive a notice. In the app the phone signed up only after a second Olora switch was turned on, and the question was asked only once an introduction was waiting. In the browser the Settings card hid itself whenever the server has no VAPID keys.
- **Fixed:** the app signs the phone up by itself once Android allows notices (an explicit "off" in Olora still wins), asks once on the Introduction tab from the first day, and Settings says in plain words when the server cannot send, when Firebase refused this phone, or when saving failed. The browser card now says when the server cannot send instead of disappearing.
- **New:** `GET /v1/devices/push/status` (what the server can send and how many of your devices are signed up, counts only) and `POST /v1/devices/push/test` (one fixed test notice to your own devices now, 6 an hour). Settings has a "Send a test notice" button that reports the result. Start-up logs `push.config` and warns `push.channel_off` naming any missing setting (names only).
- **Owner still to check on Render (olora-api):** `FCM_SERVICE_ACCOUNT_JSON` for the phone app, and `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` for browsers. The Dec 23 note said none were set; after this deploy the `push.config` line says it directly.
- **Verification on a profile is four icons:** Identity, Live person, Age 18+, Email. Green with a tick when shown as checked, red with a cross when not (not done, or kept private). A tap says exactly what that icon means. The other evidence lines (account age, username, mutual connections, communities) are no longer drawn there; the API still sends them.
- EXECUTED: typecheck; unit 368/368; PostgreSQL store tests 417/417, 0 skipped (incl. the new status and test-notice test); web build; badge markup rendered in Node.
- NOT RUN: browser journeys (no Chromium could be downloaded here), a real Android phone, a real browser notice, the Render settings themselves.

# UPDATE 2026-12-28 (updates through APKForge)
- A merge to `main` builds in APKForge and publishes itself on the website and to installed apps: `apkforge.json`, `POST /v1/app/apkforge`, `scripts/app-version.mjs`, docs/APP_DOWNLOAD.md. Needs the APKForge site version with `release-hook.server.ts` (commit "Hand finished builds of linked apps to the app's own server") to be published in Lovable. No migration.

# UPDATE 2026-12-28 (documents, start, download)
- **All kinds of documents** can be confirmed without a reviewer when nothing is in doubt: lines, barcode, or a page read twice (`trust/checks/page.ts`). Limits in docs/TRUST_CHECKS.md. Never tried with a real licence.
- **Start:** a phone that finished the account steps once never waits for the server again (it did after 24 hours). A new phone says that Olora is waking up.
- **Download:** the website needs one upload under Admin > App updates; the form reads the numbers from the file. docs/APP_DOWNLOAD.md. No migration.

# UPDATE 2026-12-27 (Trust v2 audit)
- **Fixed, each with a test that fails on the code before:** one document could confirm two accounts when both cases waited at the same time (`trust/checks/service.ts`); a small progressive JPEG or interlaced PNG could take the whole server's memory (`vision/prepare.ts`, `size.ts`); camera tickets were remembered in one process only and a repeated request lost its result; a picture note could be used for a second case (`source.ts`); without `IDV_FINGERPRINT_KEY` the duplicate check was silently off (now: no document check); many large uploads at once were all read into memory (`atOnce` in `server/app.ts`); start-up and `/readyz` did not check the constraints of 0062 and 0064, the deletion trigger or row level security (`server/coreSchema.ts`).
- **Android gallery plugin:** photos over 7.9 MB or with too many pixels were refused on Android 7 and 8, and JPEGs over 64 million pixels on every version. Fixed in the plugin (**needs a new APK**) and in `web/checks.js` (arrives by itself).
- **New files:** `database/check-trust-v2.sql` (read-only look at the live database), `database/supabase/0029_enable_rls_all_public.sql` with `database/tests/supabase-rls-sim.sh`. **No new migration.**
- **Second look at this update, same day:** a stray byte between two parts of a JPEG got past the new memory limit (480 MB again; now refused at about 95 MB, `vision/size.ts`, `prepare.ts`). `0029` now also gives the scan worker its policy where 0046 made none, and new functions are no longer open to everybody.
- **Live database:** on 2026-12-27 the owner ran `check-trust-v2.sql` there and reported every row true: 14 columns, 9 constraints, 3 triggers, and all 104 tables closed to the public key (the source makes 104 tables too). Nothing has to be applied now.
- **0029 is not needed on the live database today.** It is for a new database, and for after a migration that adds a table without its own file. Before it is ever run there: the user in `DATABASE_URL` must own the tables or have BYPASSRLS, or the API reads no rows. How to look: docs/MIGRATIONS.md; `check-trust-v2.sql` has a row for it.
- EXECUTED (Node 22.24, PostgreSQL 16): typecheck; unit 354/354; PG 412/412, 0 skipped; `test:db`; RLS simulation; 0063 to 0065 forwards, backwards and forwards on a database that held cases; web build; `cap add android` (the plugin is registered). The plugin was type-checked against the Android 16 framework with stand-ins for Capacitor and androidx.
- NOT RUN: Android build with Gradle, APK, any phone, browser journeys (no browser here), real documents, real chip, Render, `test:pgtls`.

# UPDATE 2026-12-24 (photo, age and identity checks)
- **Verification has five lines:** Account, Live person, Profile photo, Age, Identity, each with one state and one action. Everything about it, including limits and what is NOT proven: `docs/TRUST_CHECKS.md`.
- Photo: live movements compared with the profile photo on our own server (open models in `apps/api/models`, separate process `src/vision/worker.ts`). Age and identity: document picture plus live pictures, **always decided by a reviewer** (Admin > Verification). Pictures are encrypted and deleted with the decision.
- A document that says "under 18" closes the account to other members at once, through `wcim_has_restriction`.
- **The live database has 0058 to 0062 (applied 2026-12-24 in another session, as the owner reported). 0063, 0064 and 0065 are applied since (see the update above),** checked by the owner with `database/check-trust-v2.sql`. `PHOTO_CHECKS=false` on Render switches the feature off.
- Live person and profile photo are separate results of one session. No photo, dark glasses, a mask or a missed movement never refuses anybody: there is "Move the phone instead of my head" and "Ask a person to look".
- **Stars and bug reports:** `web/feedback.js` (one small sheet), `apps/api/src/admin/feedback.ts`, Admin > Community and product > Stars and bugs. No email.
- **Documents:** a passport is not required. List per country in `trust/checks/documents.ts`, all rules in docs/DOCUMENTS.md. No profile was tried with a real document.
- **Passport chip:** `plugins/chip` (new APK), `trust/checks/chip.ts`, `der.ts`; the server fetches the country list by itself. See docs/TRUST_CHECKS.md.
- **Never tried for real:** a real passport chip, a real phone camera, Safari, the download from bsi.bund.de on Render.
- Rule: never let software set age or identity to verified, never store birth dates or document numbers, never add a face search.
- NOT RUN: a real phone camera, a real person's turning head, a real passport, the picture worker on Render, real email.

# UPDATE 2026-12-23 (Telegram answers, new emails)
- **Telegram bot was silent.** Its messages reached us, our replies did not: `fetch failed` from Singapore, consistent with Node's 0.25 s limit per connection attempt. The reply is now the body of the webhook response, so Olora makes no call to Telegram at all (`trust/telegram.ts`, `admin/contacts.ts`). `main.ts` also raises the limit to 3 s for every other service (mail, Google, push).
- The bot never stays silent: a bare Start, an old link, a wrong number (it names the last two digits of both) and any other message each get a clear answer. A second link no longer breaks the open chat; the newest link a Telegram account opens wins.
- The bot remembers: the Telegram account that verified a number is kept (`telegram_links`, `expires_at = infinity`), so a bare Start or an old link is answered "already verified". A number verified earlier is recognised after one share. Forgotten when the number is changed or removed, or the account is deleted; included in the data export and in `web/privacy.html`.
- In the app, one press opens Telegram; the result is looked up every 2.5 s and at once on coming back.
- **Emails** (`email/templates.ts`): the moving Olora thread on top (`web/mail-thread.gif`), a large code, a Copy code button. Mail apps run no scripts, so the button opens `/code.html#<code>`, where one tap copies; the code stays after the `#`. Every email now has HTML, and codes open the subject line.
- No migration.

# UPDATE 2026-12-23 (invitation link = the inviter's page)
- A personal invitation link is `https://heyolora.com/@name/<ref>#<token>`. `<ref>` is the link id (22 characters): it shows the inviter's name, photo, username and headline, and nothing else. The token stays after the `#`, so it reaches no server and no log; answering needs it.
- The page is drawn by `api/invite.js` (a Vercel function, routed in `vercel.json`) because chat apps read the preview without running scripts. It asks `GET /v1/invites/card/:ref`; after 4 seconds without an answer it shows the page without the profile. Its look: `web/invite.css`, `web/invite.js`. Used, expired and revoked links show nobody.
- Links made in the Android app were `olora://…`, which no chat makes tappable (`publicUrl` is empty in the live build). They are website links now (`Olora.siteUrl`). Tap to meet pointed to olora.app, which is not ours; it points to heyolora.com now.
- No migration.
- **Link preview:** `web/link-card.jpg` (1200 × 630) and the `og:` lines in `web/index.html`; an inviter without a photo gets the same picture.

# UPDATE 2026-12-23 (one place to find people)
- **Introduction is the one place to find people.** Search on top, then the Constellation (design unchanged), your requests, other ways to find people, everyone. An opened person or result takes the place of the page; Back returns to it. There is no "Find people" screen: `data-k="search"` buttons and `?open=search` lead to Introduction with the search field ready.
- **Removed from the app, at the owner's request:** Network insights, Explore your network, starting a request to reach someone who is not on Olora. Outside-Olora requests that already exist keep their cards until they end. The server addresses (`/v1/network/explore`, `/v1/insights/network`, `/v1/offnet`) are still there and tested.
- **Tap to meet** is opened from Settings only (not Home, not the Orb).
- Choosing a person in the Constellation scrolls the ask button into view when it would be behind the bottom bar.
- **Production database:** at 14:53 (Bishkek) 0051 and 0057 were missing. Apply both (see docs/MIGRATIONS.md); all migrations are additive.

# UPDATE 2026-12-23 (simpler, and notices that arrive)
- **Goal: easier, not bigger.** Sign-up 4 to 3 steps (the last one skippable). Home shows one first step to a person with no connections. Find people has one search box. Verification is one list with one state and one action per line. Communities: join in one press. University is profile information only. The Introduction page, the Home Thread and the Connections Orb are untouched.
- **Identity:** the form that only checks how a passport number is written is no longer offered when no provider is connected (it could never verify anyone). The manual check is the one identity line.
- **Notices:** one list of events (`account/events.ts`) for push and email. See `docs/NOTIFICATIONS.md`, `docs/EMAIL.md`.
- **Suggestions:** nobody already connected or asked; same university is a reason; reasons are short; the list no longer reshuffles every 20 seconds.
- **Admin > Pilot analytics:** Weekly meaningful connections, new-member funnel, discovery totals. Nothing per person.
- **MIGRATION 0057 must be applied by hand** in the Supabase SQL editor (`database/migrations/0057_notification_channels.sql`). The API runs without it, but then: no community notices, no unsubscribe link, no email switch, no bounce list.
- **Found in production, needs the owner:** `MAIL_PROVIDER` is `none` on Render (no email at all); no FCM or VAPID settings (no push at all); `ADMIN_EMAILS` not set.
- NOT RUN: real email, real push, a real Android phone, a screen reader.
- EXECUTED: locally in one final pass (Node 22, PostgreSQL 16, Chrome headless): typecheck; unit 309/309; database constraint tests; PG 377/377, 0 skipped; TLS group; all 37 browser journeys; web build; action audit. Mail and push services were stand-ins.

# UPDATE 2026-12-23 (passkeys in the Android app)
- FOUND: the phone asked for passkey options and never came back (Render log, 2026-12-22 23:25Z sign-in, 2026-12-18 11:50Z add). `ANDROID_CERT_SHA256` was set neither in Vercel nor Render, so `/.well-known/assetlinks.json` did not exist (Android refuses) and the API would have refused the app's origin as well.
- FIXED: the fingerprint is in `android-signing.json`, read by `scripts/assetlinks.mjs` (web build) and `auth/config.ts` (API). It equals the certificate printed by the APKForge build of 2026-12-22 23:22Z. Signing in never fails silently any more.
- FIXED: "sign in again to add a passkey". An account without a password (Google) needs a sign-in from the last 24 hours, but sessions last 30 days, so it nearly always meant signing out. The card now offers "Confirm with Google": `POST /v1/account/passkeys/options` accepts `googleToken`, checked by `AuthService.confirmGoogle` against the same account's Google identity. No session is made, ended or switched.
- EXECUTED: see the commit's CI run. NOT RUN: a passkey on a real phone. Android may keep the earlier refusal for a while.

# UPDATE 2026-12-23 (Introduction Constellation kept, fixes underneath) — newest, read first
- **OWNER DECISION: the Introduction page is the Introduction Constellation (`web/constellation.js`, `docs/INTRODUCTION_CONSTELLATION.md`). Do not redesign or replace it.** A different design ("two rings", commit 0406b82) was tried and rejected the same day; the page is back to exactly how it looked in dc27cfa.
- FIXED underneath, none visible as a design change (each has a test): headlines were sent by the network API; a request stayed on screen and in the badge count after a block; people barred from introductions were offered although the request was always refused; nothing in the server ever ran `expireDue()`, so unanswered requests stayed open past 7 days and blocked a new one (now every 10 minutes, soon after start, and at once for the same request); answering a request that is already over says so plainly; "Allow introductions through me" in Privacy could not be switched off (sent to an address that refuses it); an admin could never approve an identity check (the form has five checks, Save insisted on exactly three); the outcome buttons said `aria-pressed="undefined"`.
- ALSO in this branch: `web/thread.js` is a dense folding ribbon with loose fibres, on every signed-out screen. Home no longer scrolls sideways by 2 px on phones.
- EXECUTED locally (Node 22, PostgreSQL 16, Chrome headless): typecheck clean; unit 308/308; PG 369/369, 0 skipped.
- Browser journeys: 36 of 36 in one run. The 7 that failed since before this branch (quality, trust, a11y, orb, relationships, speed, ux) now test the current Orb, Verification, Admin and Find people screens. No approved screen was changed for a test.
- NOT RUN: real Render / Supabase / Vercel, a real Android phone (frame rate, pinch), screen reader.
- OPEN: `purgeClosed()` is never scheduled, so closed requests are kept for good. How long to keep them is a policy decision.
- Deploy: web (Vercel) and API (Render) both need this change. An older API still works, without estimates for the other routes. No migration.

# UPDATE 2026-12-09 (Phase 1-3: TLS, cookie sessions, migrations, CI) — newest, read first
- Migrations are current through **0053** (`docs/MIGRATIONS.md` is the authoritative inventory; `database/migration-state.sql` checks a live database).
- DB TLS: `render.yaml` = `DATABASE_SSL=verify` (prod + staging); production refuses non-verify at boot; CA via `DATABASE_CA_CERT` or `NODE_EXTRA_CA_CERTS`. Not yet verified on a real Supabase connection.
- Cookie sessions: staging `SESSION_COOKIE=on` + `WEB_SESSION_COOKIE=1`; production `off`. New e2e `cookiesplit`. Android stays bearer.
- Full report: `docs/PHASE_1_3_SECURITY_RELEASE_REPORT.md`.
- Staging matrix with NOT RUN items and exact manual actions: `docs/STAGING_RELEASE_CHECKLIST.md`.

# CURRENT STATE (2026-12-06, final readiness pass) — read this first
Totals below are the only current ones; older "EXECUTED" totals further down are historical and superseded.
- Executed locally (Node 22.23.5, PostgreSQL 16, system Chrome): see `docs/FINAL_RELEASE_READINESS_REPORT.md` for the exact numbers per group.
- GitHub Actions: workflow corrected (separate pgstore and TLS groups) but NOT executed on GitHub by the author.
- Not executed: staging checklist (`docs/STAGING_RELEASE_CHECKLIST.md`), real-device, push, screen reader, Android/iOS.
- Commands: `npm run typecheck`; `npm test`; `npm run test:db`; `npm run test:pgstore`; `npm run test:pgtls`; `npm run test:e2e`; `E2E_ONLY=shots E2E_SHOTS=<dir> E2E_CHROMIUM_PATH=<chrome> bash apps/api/tests/e2e/run-e2e.sh`; `npm run build`; `node scripts/audit-actions.mjs .`
- Test Postgres: port 55432 user `wcim_test`, started as a non-root user. TLS tests start their own server on 55433.

## (historical) Product simplification and UX redesign (2026-12-06)
- DONE: web client only (no backend, schema or dependency change). Consolidated `web/styles.css`; Home (Thread moods, attention card, 3 people, recent activity); Connections (two sections, More ways to connect); Introduction inbox hierarchy; Profile in four groups; Orb renamed modes, person panel and list; new person card and private feedback menu; Trust and Privacy wording and grouping. Full report: `docs/PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md`.
- (superseded by the current state above) earlier run: pgstore 255 pass, 4 skipped; E2E 23/24; build ok; `scripts/audit-actions.mjs` none missing. Screenshots in `docs/screenshots/after/` (reviewed at 320, 390, 1280).
- NOT DONE: Trust Center per-signal dates for affiliation and community, Help text paths, older UX docs, screen-reader and real-device checks, a full before-screenshot set.

# Handoff — UI pass (2026-12-06)
- DONE (web/styles.css polish layer at the end, web/app.js `track(i, me)`, web/network.js placeholder): landing "How it works" alignment; ghost shadow around sign-in forms; centred landing heading on phones; Decline/Block no longer drawn as primary buttons; introduction filters and Connections/Trust section switches as even 2x2 grids on phones; destination-list inset (was 9px from edge); "Your week" rows with right-hand actions; no card shadow smear on phones; undefined CSS tokens defined (dark-mode `.notice.ok`); photo button no longer a dark disc; nested card (Settings > Updates) flattened; introduction progress says "Waiting for your answer" to the person who must answer; shorter find-people placeholder.
- EXECUTED: headless Chrome 158 at 390x844 (light, dark) and 1280x900, signed-out and signed-in screens (Home, Connections, Introduction, Profile, Find people, Edit profile, Settings, Privacy, Trust, Account, Manage, notifications) with a MOCKED API (guessed response shapes); project audit.mjs (contrast AA + 44px targets): 0 findings; `node --check` on all web/*.js.
- NOT RUN: typecheck, unit, PG, the project's E2E suite (node_modules/fastify not installed, no network), Actions, Android, real server. `track()` copy change not run through engage.e2e.mjs (its assertions are requester-side and unchanged by reading). Screens not reviewed visually: compose, staff/admin, orb detail, onboarding steps, account/privacy content with real data.

# Handoff — Gate 4–6 validation (2026-12-05)
- EXECUTED (Node 22.23.5, PG 16.15, Chrome 158 via E2E_CHROMIUM_PATH): npm ci (lockfile unchanged), typecheck clean, unit 258/258, test:db PASSED, pgstore 251/251 0 skipped (TLS ran), E2E 23/24 (notif fails with substitute Chrome), build OK.
- FIXED: P0 Telegram webhook secret leaked via GET /v1/capabilities (allow-list, mutation-checked) — ROTATE the production secret; capability test envelope; typecheck; session E2E reload race; audit closed-<details> false positive; Orb deferred detent ticks; stale ux copy; CI minimums/journeys/build/timeout.
- SESSION 2: Orb haptics fixed (deferred ticks, landing-frame check, angle-based crossing count) — 8/8 under 4x CPU throttle, 3/3 unloaded. New authz.crossuser PG tests (4) pass; pgstore 255/255, 0 skipped. CI minimum now 255.
- SESSION 3: FIXED contact-token insert racing a verification revocation (FOR SHARE on contact_verifications) and the OAuth code/state reaching request logs (scrubUrl serializer). New deterministic PG interleaving tests (revocation, deactivation), role-matrix test, real-log-stream test. Unit 259/259, PG 259/259 (TLS ran), E2E 22 in sequence + cookie (notif env). Benchmark: scripts/bench-api.ts; path search ~45 ms p50 (others <5 ms).
- OPEN: RLS policy-by-policy review, path-search profiling at scale, load testing; purge logs with instagram/callback?code=.
- NOT RUN: GitHub Actions, staging, Android. Decision NO-GO. Full detail: docs/GATE_4_6_RELEASE_REPORT.md.
- NEXT: push, get Actions green (bundled Chromium; confirm notif); rotate Telegram secret; finish remaining Phase 3/5 items.

# Handoff — Slice 4 follow-up: first full run with network (Fastify, real `pg`, PG16)

- EXECUTED (this session, Node 22.23.5, PostgreSQL 16.15 via apt, real `fastify`/`pg`): `npm install` regenerated `package-lock.json`; clean-copy `npm ci` OK; `npm run typecheck` clean; `npm test` **114/114, 0 skipped** (was 111/114); `npm run test:db` PASSED (0001-0004+0006 apply, constraint tests, rollback, re-apply); `npm run test:pgstore` **88/88, 0 skipped** (includes the formerly unrunnable `server.integration.test.ts`, `routes`, `relationships`).
- FOUND + FIXED: `server/status.ts` mapped `INVALID_CREDENTIALS` to **403** globally (Slice 4), contradicting the documented/tested **401** for login/register/oauth (3 failing tests in `server.test.ts`: login, login rate limit, oauth). Cause: the web client signs out on any 401, and account-delete with a wrong password must not do that. Fix: global map back to 401; `POST /v1/account/delete` now returns 403 for a wrong password in `social/routes.ts` (only place that needs it). Re-run: unit 114/114, pgstore 88/88 (delete-account wrong-password path is covered at service level; there is NO HTTP-level test asserting the 403 on `/v1/account/delete` yet).
- `render.yaml` buildCommand restored to `npm ci --include=dev` (lockfile now in sync). CI minimums: unit 114 (unchanged), PG 85 -> 88. GitHub Actions itself STILL NOT RUN.
- NOT RUN: browser e2e (`npm run test:e2e`; Playwright Chromium download is blocked in this sandbox), real Render/Supabase (PG17), APK/device, load tests. Mutation checks were not repeated for this fix.
- DONE (same session, later): added HTTP test `account delete with a password account` in `tests/pg/routes.integration.test.ts` (wrong/missing password => 403 INVALID_CREDENTIALS, nothing deleted; correct => 200). MUTATION-CHECKED: changing the route to 401 makes it fail (pgstore 88/89), restored => 89/89. CI PG minimum 88 -> 89. Current: typecheck clean, unit 114/114, pgstore 89/89, test:db PASSED.
- NEXT: push, confirm Actions green; then the suggested Slice 5 items in `docs/known-limitations-and-next-milestone.md`.

# Handoff — Slice 4: relationship management, identity discovery, connection onboarding

- DONE + tested (see `docs/test-report-slice-4.md`): migration `0006` (+down, SQL tests), invitation links (hash-only tokens), mutual confirmation lifecycle, trusted-relationship rule in code and DB, blocks/reports, profile/privacy/identities, account export/delete, introduction concurrency fixes (path locking), frontend tabs + `#/i/` `#/t/` links, browser e2e.
- NOT RUN here (no network): Fastify glue/`server.test.ts`/`db.diagnostics.test.ts`/`server.integration.test.ts`, real `pg`, CI, deploy. Regenerate `package-lock.json` (`zod`, `playwright` added), run CI first. Details: `docs/known-limitations-and-next-milestone.md`.
- Supabase: apply `database/migrations/0006_relationship_lifecycle.sql` then `database/supabase/0007_enable_rls_slice4.sql`. Web build: set `PUBLIC_APP_URL` for shareable links.

# Handoff — Session 14: "Server error." on every sign-in (from screen recording)

## Session 14 — what the video showed and what was done
- Video: Google sign-in opens a blank white supabase.co Custom Tab (just loading), returns to the app via `olora://` (so Supabase redirect URL IS configured), then "Server error." Email sign-in/sign-up also "Server error.". All of these end at the API returning `INTERNAL` (500).
- FOUND (executed): with the real server + migrations 0001-0004 on a clean PostgreSQL 16, register and login WORK. So app logic is fine; the failure is the deployed API <-> Supabase DB link. Reproduced the three environment failure classes against a TLS-enforcing local PG: plain connection (28000 no encryption), `?sslmode=require` (pg 8.23 verifies certs -> DEPTH_ZERO_SELF_SIGNED_CERT; Supabase would give SELF_SIGNED_CERT_IN_CHAIN), wrong password (28P01). ALL produce the identical `{"error":{"code":"INTERNAL"}}` seen in the video, and `/healthz` stayed ok because it never touches the DB.
- NOT DETERMINED: which of those the real Render service hits. I had no access to Render logs, DATABASE_URL, or Supabase (network allow-list). The first thing to do is open `<render-url>/readyz` and read `reason` (SETUP.md section 7).
- Changes: `server/dbConfig.ts` (`DATABASE_SSL` = auto|disable|no-verify|verify; strips URL sslmode when set, because URL params override the ssl option; connect timeout 10 s, keepAlive); `server/dbHealth.ts` + `GET /readyz` (503 + coarse reason, public, rate-limited, no-store); boot probe in `main.ts` logs one `db.probe.ok|failed` line with a hint, warns on the IPv6-only direct host; `classifyDbError` in `introductions/logger.ts` and `errFields` now adds `dbReason`; `pool.on('error')` (see below); `render.yaml` sets `DATABASE_SSL=no-verify`; SETUP.md updated; `.env.example`.
- Latent crash fixed: no `pool.on('error')` meant a pooler-dropped idle connection killed the whole API process. EXECUTED: killing idle backends -> process ALIVE with the handler, DEAD without it (mutation).
- Tests fixed: config exact-shape assertion (new `databaseSsl` key); search rate-limit test was wrong from the start (validation-rejected requests count toward the limit, so max 2 was exhausted before the first valid call) -> max 4.
- EXECUTED: typecheck clean; `npm test` 108/108, 0 skipped (was 99/100 with 1 failing before this session); `npm run test:pgstore` 43/43; `npm run test:db` PASSED (PG 16 local). Mutation checks (caught): stripSslParams no-op, auth-before-tls classification order. Fixed vs `DATABASE_SSL=no-verify` verified end to end with the real server: readyz 200 + login token.
- NOT RUN: real Render deploy, real Supabase, real Google round trip, APK/device, GitHub Actions. `DATABASE_SSL=no-verify` is encrypted but does not authenticate the server; for strict TLS use `verify` + `NODE_EXTRA_CA_CERTS` with Supabase's CA.
- CI unit minimum raised 82 -> 108 (unrun on Actions).
- Heads-up (not changed): PKCE verifier lives in `sessionStorage`; if Android kills the WebView while the Custom Tab is open, Google sign-in would end in "did not complete". Consider `localStorage`.


- `SETUP.md` added (full setup guide: Supabase, Google Cloud, Render, APK, troubleshooting). Project folder and zip renamed to `olora`.

- Removed the in-app "Connection settings" box (and the localStorage server override). Server address is build-time only: `scripts/build-web.mjs` default `https://olora-api.onrender.com`, override with `API_BASE_URL` (must be https origin, build fails otherwise). `render.yaml` CORS_ORIGINS now https://localhost,http://localhost,capacitor://localhost. EXECUTED: build, node --check, headless UI flow (0 errors), auth screen has no settings box. NOT RUN: APK, real server.

- Render build failed: `npm ci` rejected package-lock.json (no @capacitor/app, @capacitor/browser, @capacitor/core, tslib entries; the lockfile in this repo was never regenerated after Session 9). `render.yaml` now uses `npm install --include=dev --no-audit --no-fund`. TODO: run `npm install` with network, commit the lockfile, then restore `npm ci`. GitHub Actions CI uses `npm ci` and will fail until then. Could not regenerate offline.

## Session 13d — free hosting (Render) + trustProxy
- `render.yaml` (Blueprint, free plan, Singapore): build `npm ci --include=dev`, start `npm start`, health `/healthz`, env preset; only `DATABASE_URL` (Supabase Session pooler string) is entered in the dashboard. Free tier sleeps after ~15 min idle (slow first request); see https://render.com/docs/free.
- `TRUST_PROXY` env (default false) -> Fastify `trustProxy`; set true on Render so per-IP rate limits see real clients.
- EXECUTED: loadConfig run directly (default, TRUST_PROXY=yes rejected, =true accepted). NOT RUN: server.test.ts, Render deploy. The existing config test (line 46) was already stale (expected no corsOrigins/supabase keys) - fixed to the current shape, unverified.

## Session 13c — own Supabase project "Olora" (ref reazimolvvcatpirqqsk, ap-northeast-1)
- Google sign-in no longer uses DuoSpace's project. Build defaults (`scripts/build-web.mjs`, `.env.example`) now point at https://reazimolvvcatpirqqsk.supabase.co with its publishable key (public value).
- EXECUTED via Supabase tool: migrations 0001-0004 applied to that project, plus `0005_enable_rls_deny_data_api` (RLS on, no policies, all 14 tables; copy in `database/supabase/0005_enable_rls.sql`, NOT part of the local test harness). Verified: list_tables shows 14 tables, rls_enabled true, 0 rows. Constraint/trigger behaviour on Supabase's PG17 NOT tested (local tests ran on PG16).
- STILL MANUAL (dashboard): Authentication > Providers > Google (client ID/secret from a Google Cloud OAuth client named "olora", authorised redirect URI https://reazimolvvcatpirqqsk.supabase.co/auth/v1/callback); Authentication > URL Configuration: add `olora://auth/callback` to Redirect URLs and set Site URL to the API/app URL. NOT RUN: any real Google round trip. API host not deployed; its DATABASE_URL must be this project's Session pooler string and SUPABASE_URL/SUPABASE_ANON_KEY the values above.
- docs/google-signin-supabase.md still describes DuoSpace; treat it as historical.

## Session 13b — name
- Root `package.json` + `package-lock.json` `name` is now `olora` (APK builders usually take the launcher name from it; before it was `who-can-introduce-me`). NOT RUN: APK build. If the APK still shows the old name, set the builder's app-name field to `olora`; the repo cannot override it. Workspace names `@wcim/*` unchanged (internal).

## Session 13 — Slice 3: route search + introductions list + UI wiring
- `GET /v1/introductions?limit=` (default 50, max 100): requests the caller may see, newest first, with display names of the 3 parties. Same visibility as `canSee` (target only after connector accepted). `IntroductionService.list`.
- `GET /v1/search?targetId=<uuid>` (rate limit 30/min/IP, `searchRateLimit`): `src/search/service.ts`. Runs the engine (maxHops 3) in a REPEATABLE READ snapshot. Returns only FIRST-hop connectors (id + name, fewest hops, `canRequest` = 2 hops). Deeper users are never named. Missing/hidden/blocked/self/no-path all => `{status:'none_found',routes:[]}`. Lookup by id only (no directory/name search). Route is only registered when `search` is passed to `buildApp` (main.ts does).
- Web client: removed localStorage recent-IDs and the manual connector/target ID form. Now: Find a route (target ID) -> routes -> Ask -> message -> send; "Your introductions" list loads from the server; actions refresh it. Removed the card fade-in (it replayed on every re-render); auth screen keeps it.
- EXECUTED: 4 new search unit tests pass (+1 mutation caught: naming non-first-hop users); all 82 non-server unit tests pass (`node --test`, 0 skipped); list SQL (the exact query) run on real PostgreSQL 16 after applying 0001-0004: requester 1 row, connector 1, target 0 before connector accept and 1 after, stranger 0; `node --check`; web build; headless Chromium 390x844 with a MOCKED API, light + dark: search, none-found, compose, send (POST body checked), list refresh, 0 page errors; screenshots viewed.
- NOT RUN (no node_modules/network): `npm ci`, typecheck, `server.test.ts` incl. 2 NEW tests (list, search) and the fake `IntroService.list` addition, the PostgreSQL integration tests (need `pg`), `IntroductionService.list` through the Node service (SQL verified via psql only), real server + real device. No PG integration test exists yet for `list`. CI unit minimum left at 82: I could not count the real total (server tests unrunnable); raise it after the first green run (expect +6).
- Open: users can only be found by ID, so there is no way yet to learn a target's ID (needs a share link / invite flow, a product decision). No outbox worker, no scheduler for expireDue/purgeClosed, no notifications. Search results are not paginated (max 10 connectors).
- NEXT: run `npm ci && npm run test:all`, fix whatever the 2 new server tests show; then outbox worker + scheduler, then the relationships/contacts UI (nothing creates edges from the client yet, so search returns nothing for real users).

## Session 12 — UI redesign
- Rewrote `web/styles.css` + views in `web/app.js`: branded auth screen (logo, tagline, Google button first, email form, connection settings tucked in a collapsible), topbar, role-aware introduction card (status pill, only the actions that role may take in that status), toasts instead of inline errors, spinners, focus rings, dark mode, safe-area, reduced-motion. Logic (API calls, PKCE, deep links) unchanged.
- EXECUTED: headless Chromium (Playwright) at 390x844: auth screen and a mocked introduction card rendered with no page errors; screenshots viewed. NOT RUN: dark mode screenshot, real device, register view, error toasts against a real server.
- `docs/supabase-secrets.md`: how to add keys to Supabase Edge Function secrets. This repo has no Edge Functions yet.

## Session 11 — olora logo
- Logo (indigo #2f2e7d, white ring, coral dot #ff7a59) added: `web/logo.svg`, `web/favicon.svg`, `web/icon-192.png`/`icon-512.png` (rounded, web), shown in the app header on every screen.
- Android launcher sources: `assets/icon-only.png`, `assets/icon-foreground.png` (+ `icon-background.png` solid indigo, adaptive icon, mark inside the 66% safe zone), `resources/icon.png` (1024). Generated with PIL.
- UNKNOWN: whether the APK builder picks these up automatically (it did not say). If the APK still has the default icon, upload `assets/icon-only.png` in the builder's icon field.
- EXECUTED: icon generation (preview viewed), node --check, web build lists the new files in dist/. NOT RUN: APK build.

## Session 10 — name "olora" + deep link
- Visible app name in the web UI/title is now `olora`. The launcher name on the APK comes from the BUILDER's app-name field (env APP_NAME was `who-can-introduce-me`), not from this repo: set it to `olora` there. package.json `name` left unchanged (lockfile).
- Deep link scheme `olora://`: `olora://auth/callback` (Google sign-in return) and `olora://introduction/<id>` (opens that introduction; remembered until signed in; `?intro=<id>` on web). `android-expected-schemes.txt` (=`olora`) tells the builder which scheme its manifest check requires.
- Supabase redirect URL to add: `olora://auth/callback` (replaces the earlier `app.whocanintroduceme://...`). Default `APP_SCHEME` is now `olora`.
- EXECUTED: node --check, build script. NOT RUN: APK build, a real deep-link tap on a device. RISK: if the builder injects a different scheme than `olora`, its manifest check fails - then delete android-expected-schemes.txt or change both.

## Session 9 — Google sign-in via Supabase (DuoSpace project) + Capacitor plugins
- Capacitor plugins `@capacitor/app` + `@capacitor/browser` ^8 are in package.json/lockfile (user ran npm i; clears the builder's OAuth-readiness fatal checks - builder NOT re-run).
- Migration `0004_oauth_identities(.down)` + SQL assertions; harness scripts updated (14 tables, 19 objects, 0004 in up/down). NOT RUN (no PostgreSQL here).
- `auth/supabase.ts` (verifies token via Supabase `/auth/v1/user`), `AuthService.loginWithOAuth`, route `POST /v1/auth/oauth/supabase` (public, rate-limited, 503 OAUTH_DISABLED when unconfigured), config `SUPABASE_URL`/`SUPABASE_ANON_KEY`.
- Web client: "Continue with Google" button (PKCE, state check, Capacitor Browser + `appUrlOpen` deep link). Build bakes DuoSpace's public URL + publishable key by default (`APP_SCHEME` default `app.whocanintroduceme`).
- EXECUTED: 7 new unit tests (auth.supabase 2, auth.oauth 5) pass via `node --test`; `node --check` on client; build script run; PKCE challenge matches the RFC 7636 test vector.
- NOT RUN: npm ci, typecheck, the server.test.ts additions (2 new + 2 CORS from Session 8; need fastify), PostgreSQL tests, real Google round trip, APK build. Real Google sign-in has NEVER been exercised.
- Read `docs/google-signin-supabase.md`: manual dashboard steps (redirect URL) and the collision finding (DuoSpace `handle_new_user` creates a `profiles` row for every new auth user). Production was only read, never modified.
- Open: confirm the deep-link scheme the APK builder writes into AndroidManifest matches `APP_SCHEME` and the Supabase redirect entry; no sign-out of the Supabase session (by design); no email verification for password accounts.


## Session 8 — Web client + build script (fixes APK builder WEB_BUILD_FAILED)
- Cause of the failure: no `build` script and no `index.html` anywhere (API-only repo), so the APK builder found no web output (`DETECTED_FRAMEWORK: static-web`, `WEB_DIR: dist`).
- Added `web/` (index.html, app.js, styles.css; dependency-free, no npm install needed) and `scripts/build-web.mjs`; root `npm run build` copies `web/` -> `dist/` and writes `dist/config.js` from optional env `API_BASE_URL`.
  Client: server-address setting, register/login/logout, create introduction (Idempotency-Key per action), open by ID, the 5 transition actions. No list endpoint exists, so recent IDs are kept in localStorage.
- API: exact-origin CORS allow-list (`CORS_ORIGINS`, never `*`; default none) + preflight before auth; `.env.example` has `CORS_ORIGINS=https://localhost` (Capacitor Android default origin).
- EXECUTED: `node scripts/build-web.mjs` produced dist/{index.html,app.js,config.js,styles.css}; JS syntax checked with `node --check`.
- NOT RUN (no network/node_modules in this session): `npm ci`, typecheck, unit tests incl. the 3 NEW CORS/config tests in server.test.ts, PostgreSQL tests, the APK build itself. Run `npm run test:all` first next session; CI minimum unit count not raised for that reason.
- Known: the client is a minimal placeholder UI (no graph search endpoint exists yet); the APK's API address must be set in-app or via `API_BASE_URL` at build; Android cleartext HTTP is blocked, use HTTPS.


## Session 7 — Real authentication (done)
- Migration `0003_auth(.down)` + 13 SQL assertions: `user_credentials` (scrypt hash only, CHECK rejects non-hash), `auth_sessions` (SHA-256 token hash only, expiry/revoke checks, cascades).
- `src/auth/`: `password.ts` (node scrypt N=16384 r=8 p=1, NFKC, params in the hash, hostile stored params rejected), `service.ts` (`register`, `login`, `authenticate`, `logout`, `logoutAll`).
  Login failures are uniform (a dummy hash is verified for unknown emails to equalise timing); inactive accounts cannot log in and lose access immediately; sessions 30 days.
- HTTP: `POST /v1/auth/register|login|logout|logout-all`, `GET /v1/me`; `@fastify/rate-limit` 10/min/IP on register+login. The old stop-gap signed tokens, `SESSION_SECRET` and `npm run token` are REMOVED.
- Routes are defined inside a child plugin so they load AFTER the rate-limit plugin (found by a failing test: without it the limiter silently did nothing).
- Tests: 82 unit / 43 PostgreSQL, 0 skipped. Mutation-checked: revocation, expiry, account status (authenticate), account status (login), raw-token storage — all CAUGHT.
  Real process verified with curl (register, duplicate 409, bad login 401, login, /v1/me, logout then 401, 429 after 10 bad logins, no token/password in logs).
- NOT done / known: no email verification or password reset; no per-account lockout (only per-IP, in memory, single instance); register reveals whether an email exists (EMAIL_TAKEN) — enumeration
  risk until rate limits + verification exist; no CORS yet (needed for a browser/Capacitor client); no session listing UI; no password change; `last_used_at` not tracked; scrypt cost not tuned for production hardware.
- NEXT (client): `apps/web` (Vite + React) with login/register + introductions screens, CORS on the API, then Capacitor Android wrap so the APK builder has a `dist/index.html` + `npm run build`.

## Session 6 — Fastify API scaffold (done, Slice 3 started)
- `apps/api/src/server/`: `app.ts` (factory; /healthz, POST /v1/introductions, POST /v1/introductions/:id/transitions, GET /v1/introductions/:id), `config.ts`
  (fail-fast env validation), `auth.ts` (HMAC-signed bearer tokens — STOP-GAP, not real login), `main.ts` (pool, graceful SIGTERM/SIGINT), `mintToken.ts`.
  Fastify 5.12.8 (apps/api dependency). Acting user always comes from the token, never the body; JSON-schema validation (no extra fields); bodyLimit 8 KB;
  service codes mapped to HTTP statuses (see app.ts), body is code-only; unexpected errors => generic 500; `Authorization` redacted from logs.
- Tests: 78 unit / 36 PostgreSQL, 0 skipped, `npm run test:all` green TWICE. Real process verified by hand with curl (health, 401, create 201, connector_accept 200,
  placeholder secret refused, SIGTERM clean). CI minimums 78 / 36; Actions still NOT RUN.
- NOT done (updated in Session 7: auth + rate limiting on auth routes now exist): CORS, security headers (helmet), TLS/proxy settings (`trustProxy`), graph SEARCH endpoint
  (must use `withGraphSnapshot`), outbox worker, scheduler for `expireDue`/`purgeClosed`, OpenAPI docs, graceful draining of in-flight requests beyond Fastify's default.

## Session 5 — Slice 2 gap closure (done)
- **Graph re-check on accept**: `connector_accept` and `target_accept` now re-verify requester->connector->target INSIDE the row-locked transaction, on the same
  connection (no second pooled connection). Failure = `NOT_ELIGIBLE`, no state/audit/outbox change; declines and cancels never need the graph; idempotent replays
  return the stored result without re-evaluating. Switch: `recheckOnAccept: false`. A refused request stays open until it expires/is declined/cancelled (no new status, no migration).
  Store errors during the check abort the transaction => `INTERNAL` (not read as 'no path').
- **Structured logging**: `introductions/logger.ts` (`Logger`, `jsonLogger`, `noopLogger`, `errFields`), injected via `ServiceOptions.logger` (default no-op).
  Fields are ids/codes/counts only; errors log class name + SQLSTATE only (never driver messages — they can embed row values). Not wired to any server yet.
- **Retention**: `purgeClosed(olderThanMs, limit)` deletes terminal requests decided > olderThanMs ago (min 24h, else no-op), keeps any request with an undelivered
  outbox row, cascades audit/idempotency/outbox, SKIP LOCKED for concurrent workers. Nothing schedules it. Policy numbers (how long to keep) are NOT decided — caller chooses.
- Tests: 71 unit / 35 PostgreSQL, 0 skipped, `npm run test:all` green TWICE on PostgreSQL 16 (local apt install, not docker). Details + mutation results: `docs/test-report-slice-2.md`.
- CI minimums raised to 71 / 35. GitHub Actions itself STILL NOT RUN.

## Remaining Slice 2 gaps (still open)
- Eligibility at `create` is still checked before its transaction (snapshot then insert). Accept paths are now tight, create is not; target consent remains the real gate.
- No retention/anonymisation POLICY for audit rows of deleted users (FK cascade) beyond `purgeClosed`; no cooldown/abuse limit after terminal states; no scheduler for `expireDue`/`purgeClosed`.
- No HTTP layer, auth, rate limiting, outbox consumer.

## Completed (actually implemented and executed)
- Monorepo skeleton: root manifests, strict tsconfig, `.env.example`, `.gitignore`, `docker-compose.test.yml`, CI workflow (CI itself never run).
- Graph engine (`apps/api/src/graph`): types, eligibility policy, bounded BFS, deterministic ranking, honest completeness semantics,
  in-memory store, `PgGraphStore` (SQL written, not executed).
- Migration `0001_graph_core(.down).sql`, SQL constraint tests, `run-db-tests.sh` (written, NOT executed).
- Tests: see `docs/test-report-slice-1.md`.

## Tests (exact)
(Historical Slice 1 numbers: unit 61/61.) CURRENT after Session 5: type-check clean; unit 71/71; PostgreSQL integration 35/35; DB migration tests PASSED; 0 skipped.

## Session 4 — CI wiring (done)
`.github/workflows/ci.yml` rewritten (npm ci, least-privilege permissions, concurrency, timeout, DB wait, failure-log artifact) + `ci/assert-no-skips.sh`.
Verified locally by simulating every step from a fresh unzip and by 11 negative tests (see docs/test-report-slice-2.md). Actions itself NOT RUN.
FIRST THING next session on a machine with GitHub access: push, open the Actions run, and confirm it is green; fix whatever the real runner shows.

## Session 3 — Slice 2 (see docs/test-report-slice-2.md, docs/architecture.md)
Delivered: migration 0002 (+down, +43 SQL tests), pure state machine + 7 unit tests, `IntroductionService` (create/transition/expireDue/get),
15 PostgreSQL integration tests incl. concurrency + fault injection, harness now applies/tests/rolls back both migrations. All green twice; 3 mutations caught.
Known risks / deliberate gaps (NOT done):
- Eligibility is checked BEFORE the create transaction (snapshot, then insert): the path can change in between. Connector/target accept do NOT re-check the graph.
  The target's own consent is the real gate; revisit if introductions must die when an edge is revoked.
- Service maps every unexpected error to `INTERNAL` and does not log (no logger yet). Add structured logging before any server uses it.
- No HTTP layer, auth, rate limiting, outbox consumer, or scheduler for `expireDue`. `withGraphSnapshot` is used by create but the Slice 3 search endpoint must use it too.
- Outbox/audit rows are deleted with their request when a user is deleted (FK cascade) — no retention/anonymisation policy yet.
- Requester cannot re-request the same triple while one is open; after terminal they can immediately (no cooldown / abuse limit beyond the open cap).
- Contact details are never exchanged by this slice; `accepted` is only the consent outcome.

## Session 2 additions
- `npm run test:all` one-command gate; `test:pgstore` self-resets schema. `withGraphSnapshot` (REPEATABLE READ) + 3 snapshot tests, mutation-checked.
- Resolves the 'no snapshot' risk at store level; callers must use it (not wired yet).

## Gate status (verified earlier)
`npm run test:db` PASSED and `npm run test:pgstore` PASSED (7/7) on real PostgreSQL 16.15; typecheck clean; unit 61/61. Slice 1 acceptance gate is MET.
SQL written earlier was correct as-is — no fixes were required. See `docs/test-report-slice-1.md`.

## Not verified (historical list; PostgreSQL items below are now resolved except concurrency)
- ALL PostgreSQL behaviour: migration syntax, constraints, triggers, rollback, PgGraphStore SQL, store equivalence, concurrency.
  (Resolved: gate met.) Still open: concurrency, snapshot reads.
- `npm install`, Vitest, Fastify, React, Playwright: not installed (no network). No lint. No CI run.
- Previous archive/tests (17 tests, 51-test target): lost, not recovered.

## Known issues / risks / deviations
- Not created yet: apps/web, packages/ui, packages/config, docs/api.md, privacy.md, threat-model.md, deployment.md, e2e tests, Fastify server.
- Tests use `node:test` (not Vitest) because dependencies could not be installed; migrate later if desired.
- `path_limit` is conservative (may be reported when deeper unexplored levels exist).
- Imported edges (when opted in) skip dual confirmation — decision to revisit with the import adapter.
- Pg store reads edges, confirmations, evidence in separate queries (no snapshot); the engine re-verifies confirmations so stale reads fail closed
  for eligibility, but evidence ranking could momentarily differ under concurrent writes. Consider REPEATABLE READ in Slice 3.
- `users` flags vs `consents` rows can diverge until Slice 2 synchronises them. No least-privilege DB roles yet.
- Live-edge uniqueness ignores expiry (expired-but-unrevoked edges block re-creation until revoked).
- Competitor/Meta documentation research (Parts 2, 9) was not performed (no network).

## Next milestone
0. Slice 1 and Slice 2 core are DONE. CI wiring is DONE (unrun on real Actions). Slice 2 gaps (re-check on accept, logging, purge) DONE in Session 5. Next: Slice 3 remainder (real auth, search endpoint, outbox worker, rate limiting).
1. (done) On a machine with Docker/Node + network: `npm install`, `npm run db:up`, `npm run test:db`, `npm run test:pgstore`; fix whatever fails.
   Only then declare Slice 1 complete.
2. Then Slice 2 (introduction system): `0002` migration for introduction_requests / audit_events / notification_outbox, state machine,
   transactional transitions with row locks, idempotency, outbox, concurrency tests on real PostgreSQL.

## Update: usernames + Instagram verification (migration 0008)
- Invitation/link system removed. Users have unique usernames (required after sign-in); others find them by exact username if `discoverable`, then send a connection request that must be confirmed.
- Instagram: Meta "Instagram API with Instagram Login" OAuth only (Business/Creator accounts). Set INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET / INSTAGRAM_REDIRECT_URI (+ PUBLIC_APP_URL, APP_SCHEME). Not tested against real Meta; Fastify wiring (`server/app.ts`) not run here (no fastify installed). Run `npm ci` and the full suite first.

# Update: minimal UI + dark mode (web only)
- `web/styles.css` rewritten: flat sections with hairlines instead of cards, underline tabs, outlined secondary buttons, dot-style status labels. Dark tokens keep layers rising (page < field) so inputs are never darker than the page; `theme-color` meta now follows the colour scheme. `app.js` untouched.
- `apps/api/tests/server.test.ts`: config shape assertion updated for `instagram`, `appScheme`, `webReturnUrl` (was the one failing unit test). EXECUTED: typecheck clean, `npm test` 116/116.
- Checked visually (headless Chromium, 390px, mocked API) in light and dark: sign-in, Find (with a result), Connections, Profile. NOT RUN: real device/WebView, `test:db`, `test:pgstore`, e2e.
- FOUND + FIXED: `database/run-pgstore-tests.sh` never applied migration 0008 (or its down), so 45 username/Instagram/relationship tests failed with `relation "instagram_oauth_states" does not exist`. EXECUTED against real PostgreSQL (bundled pgserver): `npm run test:db` PASSED (0001-0004+0006+0008 apply, constraint tests, rollback, re-apply); `npm run test:pgstore` **97/97, 0 skipped**. CI minimums raised: unit 114 -> 116, PG 89 -> 97 (Actions itself NOT RUN). Still NOT RUN: browser e2e, real device, real Meta/Supabase/Render.


## Slice 5 — Connection Atlas UI (2026-11-28)

- New porcelain/graphite/signal-blue visual system with OS-aware dark mode.
- Four primary destinations: Discover, Connections, Introductions, Profile.
- Introduction activity has its own destination; discovery is no longer overloaded with the introduction inbox.
- New local editorial WebP assets in `web/assets/`; no third-party image hotlinks.
- Audit and exact validation limits: `docs/slice-5-product-ui-audit.md`.
- Backend/API/database contracts were intentionally preserved in this UI-focused pass.


## Identity system update (2026-11-29)
The Instagram OAuth verification feature has been retired from the product. Do not configure INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_CONFIG_ID or INSTAGRAM_REDIRECT_URI. Legacy database migration history is retained for upgrade safety; no current user-facing Instagram verification is offered. Olora trust signals are based only on mutually confirmed Olora relationships and are not legal identity verification.


## 2026-11-29 identity and UI update
Instagram OAuth is retired from the current product; remove all legacy INSTAGRAM_* variables from Render. Apply database migration 0010. The Discover hero uses a CSS connection atlas rather than editorial photography. Profile settings include system/light/dark appearance and an opt-in aggregate count of confirmed Olora relationships. See `docs/identity-and-trust.md`.

## Post-redesign quality gate
See docs/POST_REDESIGN_QUALITY_REPORT.md. New: `npm run test:pgtls`, quality and a11y journeys. Postgres for tests: port 55432 (start as a non-root user).


## Final authorization/staging pass (2026-12-06)
See docs/FINAL_STAGING_AND_AUTHORIZATION_REPORT.md. Bench: `BENCH_SIZES=100,320,1000,5000 bash database/run-discovery-bench.sh` (results in docs/benchmarks). Staging, GitHub Actions: NOT RUN. Recommendation: CONDITIONAL GO web/staging, NO-GO native/push.
