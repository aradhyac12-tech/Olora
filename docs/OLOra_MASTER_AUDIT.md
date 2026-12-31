# OLOra — Master Audit (Phase 1, audit only)

Date: 2026-12-03. No source file was changed for this phase; this document is the only file written.

## 0. How to read this report

This is an honest first-pass audit, not an exhaustive one. Every claim carries one of three tags:

- **[V] Verified** — I ran it or read the exact code and quote the file.
- **[C] Code-read** — read in code, not executed.
- **[A] Assumption / needs runtime test** — not confirmed.

**Coverage.** I read in depth: `web/network.js`, the discovery and nearby service (`apps/api/src/discovery/finding.ts`), migrations 0021 and 0029, the route table in `apps/api/src/trust/routes.ts`, the tab bar, and the Orb loop and motion handling. Everything else (all of `web/app.js` at 1,611 lines, `staff.js`, `trust.js`, `signin.js`, the other ~35 services, all 30 migrations, every RLS file, every plugin source, every button) was **not** read line by line. The 15-item scope in your brief is **not** fully covered. Section 9 lists what remains, so nothing is implied to be done that is not.

**Caveat on the working tree.** Before this brief arrived I had uncommitted, partly tested changes: the post-login permission screen (`O.accessGate`, `O.DO.accessAllow`, `O.homePeople`), phone-number CSS stabilisation and a new `access.e2e.mjs`. Findings F-01 and F-02 come from that work. I did not touch the source after the brief arrived, apart from the one-line reorder described under F-01, which was made before it.

## 1. What was executed

| Check | Result |
|---|---|
| `npm run typecheck` | **Pass** [V] |
| `npm test` (unit) | **146 / 146 pass** [V] |
| `npm run build` (web) | **OK** [V]. Warnings: `CONTACT_EMAIL` and `GRIEVANCE_OFFICER_NAME` unset, so legal pages show no contact or grievance officer |
| New `access.e2e.mjs` | First run **failed** and found F-01 (section 3). After the one-line fix, the re-run was **killed by my 590 s time cap (exit 143)**. **Not verified.** |
| DB migration tests (to 0030), 193 pgstore tests, e2e journeys | Passed earlier in this engagement, in subset batches. **Not re-run now.** The full e2e suite has never completed green in one run (orb haptics journey is timing-flaky inside long runs, passes alone). |
| Android build, real-device tests, accessibility audit, performance measurement, query plans, 1,000 and 10,000 contact tests | **Not executed.** No device, no APK toolchain here, and no such tests exist. |
| Supabase RLS against a live project | **Not executed.** |

## 2. Architecture overview [C]

- **API:** Fastify and TypeScript (`apps/api/src`), with services behind `trust/wire.ts` and routes in `trust/routes.ts` (about 97 route declarations). Graph and introductions are under `social/` and `graph/`. Discovery is in `discovery/`. TypeScript runs with `erasableSyntaxOnly`.
- **DB:** PostgreSQL, migrations 0001–0030 (some numbers skipped), a matching `database/supabase/*` RLS series up to 0025, and `audit_rls.sql`.
- **Web:** vanilla JS and CSS, built by `scripts/build-web.mjs`. Modules: `app.js` (state, render, handlers), `network.js` (contacts, nearby, permissions), `orb.js` (canvas), `discover.js`, `staff.js`, `trust.js`, `signin.js`, `update.js`, `gestures.js`, `sw.js`. The CSP in `web/index.html` forbids inline script and style.
- **Android:** Capacitor 8 wrapper. The repo holds four local plugins (`plugins/location|notify|passkey|touch`) and `@capacitor-community/contacts`. **There is no `android/` project in the repo.** An external builder generates it, so the app-level manifest, `google-services.json` and deep-link intent filters cannot be audited here [V].

## 3. Confirmed bugs and findings

Severity: P0 breach or corruption, P1 core feature broken or privacy issue, P2 important, P3 minor.

### F-01 · P1 · Post-login "Nearby" step could never succeed [V]
- **File and function:** `web/network.js`, `O.DO.accessAllow`; server side `apps/api/src/discovery/finding.ts`, `here()`.
- **Root cause:** `here()` inserts a presence row only `WHERE EXISTS (… people_finding … AND nearby)`, otherwise it returns `FORBIDDEN`. My new screen called `POST /v1/finding/here` before `PUT /v1/finding {nearby:true}`.
- **Reproduction:** run `access.e2e.mjs`. The log shows `RESP POST /v1/finding/here 403 {"error":{"code":"FORBIDDEN"}}`, and the screen shows "Could not get your location".
- **Fix:** switch Nearby on first, then post the area. This is a one-line reorder, already applied before this phase and **not yet verified by a completed run**.
- **Dependencies:** the access gate.
- **Test:** `access.e2e.mjs`, with a timeout above 590 s or run alone.

### F-02 · P2 · The 403 surfaced as "Could not get your location" [V]
The UI's `fail('location', e)` maps any API error to a location message, so a server-side authorisation failure looks like a phone problem. Fix: map by error code. Test: an e2e where the API returns 403.

### F-03 · P1 (privacy) · Contact matching uses unsalted SHA-256 of emails [V]
- **Files:** `web/network.js` (`sha`, contacts loop), `apps/api/src/discovery/finding.ts` (`matchContacts`), migration 0021.
- **Facts:** the phone sends `sha256(lowercase(trim(email)))`. The server compares it to `encode(sha256(convert_to(u.email,'UTF8')),'hex')`. There is no secret key and no per-user salt.
- **Impact:**
  1. The hashes are guessable. Anyone who can read request bodies, such as logs, a proxy or a breach, can recover addresses with a dictionary attack. The code comment and UI copy ("scrambled codes", "your contacts never leave it") overstate the protection. These are only one-way hashes, not anonymous.
  2. Membership oracle. A member with `by_contacts` on can test whether any email belongs to a discoverable, verified member. The rate limit is 12 requests per hour × 100 hashes = about 1,200 guesses per hour per account. Bounded, but non-zero, and an attacker can run many accounts.
- **Fix options:**
  - Server-keyed tokens (HMAC with a server secret) — cheap and meaningful.
  - OPRF or PSI — higher assurance but real operational cost.
  - Either way, reword the UI copy.
- **Test:** a unit test that the wire format is not a bare SHA-256, plus a rate-limit test.

### F-04 · P2 · Matching performance degrades with users [C]
`matchContacts` computes `sha256(convert_to(u.email))` for every user row (no functional index), so each request is a full scan of `users`. Fix: store `email_hash` (HMAC) as an indexed column on `contact_verifications` and match on that. Test: `EXPLAIN` on a seeded table of 100k users.

### F-05 · P2 · Contact normalisation is minimal [C]
- **Handled:** trim, lowercase, 254-character cap, de-duplication within a scan.
- **Not handled:** Unicode normalisation, invalid-address validation (any string up to 254 characters is hashed), or Gmail dot and plus aliases. Email only: **no phone matching exists at all**, although phone verification exists (`/v1/contact/phone*`). [A] Whether `users.email` is stored lowercase decides if mixed-case accounts ever match; this was not verified.
- **Test:** table-driven normaliser tests.

### F-06 · P2 · Contact scan silently truncates and loses partial results [C]
`Object.keys(emails).slice(0, 1000)` drops contacts 1,001 and beyond without telling the user. The chunk loop is sequential, and `ppl.contacts` is only set at the end, so a network failure on chunk 8 discards chunks 1–7. Fix: show "looked at the first 1,000", and keep partial results. The 12 per hour cap allows 1,200 hashes. Test: 1,000 and 10,000 contact scans with network failure injected. None exist today.

### F-07 · P2 · Nearby ordering is alphabetical, not relevance [V]
`ORDER BY lower(u.display_name)` in `nearby()`. There is no use of shared interests, communities or mutual paths, so the ranking requested in your brief does not exist for Nearby.

### F-08 · P2 · Nearby cell geometry [C, with arithmetic]
- Cells are 0.01° of latitude and longitude. Longitude width shrinks with latitude, about 0.8 km at 42°N, so "about 1 km" varies by place.
- The query matches cells within ±1, so there are no false negatives at cell edges, but the effective radius is roughly 1–2 cells and non-uniform.
- No wrap at the antimeridian (±180°), so two people on either side of it never match.
- A viewer must have their own live presence to see anyone. This is intentional ("only people who also share theirs") and it is not explained in some empty states [A].

### F-09 · P3 · A GET request performs writes [V]
`nearby()` runs `DELETE FROM nearby_presence WHERE expires_at <= now()` on every read. It contends under load. Fix: a scheduled sweep, or filter only.

### F-10 · P2 · Navigation does not match the product spec [V]
`web/app.js` line 1154: `TABS = Home, Discover, Connections, Introductions, Profile` — **five** tabs, labelled "Introductions". Your target is four (Home, Connections, Introduction, Profile). Every e2e journey uses the `Discover` tab (`support.mjs` `lookup`), so folding it into Connections touches many tests. This needs an old-to-new feature map first (section 7).

### F-11 · P2 · Android: `READ_CONTACTS` lives in the location plugin's manifest [V]
`plugins/location/android/src/main/AndroidManifest.xml` declares ACCESS_COARSE and FINE_LOCATION and READ_CONTACTS. Contacts permission belongs with the contacts feature. Nothing else in the app manifest can be checked (no `android/` project). Play Console: `READ_CONTACTS` is a sensitive permission needing a declaration; the Android 17 Contact Picker question is **[A] unresearched**. Fine location is declared although the code only needs coarse (cell is about 1 km). Reduce to coarse.

### F-12 · P2 · Push is off by design, so "notifications" are partly aspirational [V]
Native push registration is gated behind `PUSH_NATIVE=1` (crash fix) and needs `google-services.json` in the builder. Until then, the in-app inbox is the only delivery. Your brief says never to show a notification as delivered when only an in-app record exists. I did **not** audit the outbox and delivery-status wording [A].

### F-13 · P3 · CSP is broader than needed [V]
`web/index.html`: `connect-src 'self' https:` and `img-src 'self' https: data:` allow any https host. Fix: restrict `connect-src` to the API origin (and Supabase if used), `img-src` to the avatar host.

### F-14 · P2 · Session storage and database TLS not fully traced [A]
- `app.js` sends `Authorization: Bearer <s.token>`. I did not trace where `s` is persisted (localStorage versus sessionStorage), so the XSS exposure is unknown. The CSP helps.
- `server/dbConfig.ts` supports `disable`, `require` (no certificate verification) and `verify`. The effective production default was not checked. `require` does not verify the server certificate.

### F-15 · P2 · Orb [C]
- **Good:** the animation loop pauses when hidden or offscreen (`wake()` checks `visible` and `document.hidden`), reduced-motion is honoured (`olora.motion` or the OS setting), and history mode orders by `confirmedAt`.
- **Gaps [A]:** only 4 `aria-` occurrences in `orb.js`, so keyboard and screen-reader access is probably thin. No FPS, memory or battery numbers were measured. No tests with 100 or 500 connections. Any large-network fallback is unverified.
- **Test flake:** the orb haptics journey is flaky inside the full-suite run.

### F-16 · P2 · Known open items from earlier work
- Installed apps do not read `/v1/app/release` yet (OTA is admin-side only).
- APK upload to a real Supabase bucket was never exercised.
- No Capacitor-native end-to-end test exists. The access-gate e2e uses a stand-in `window.Capacitor`, which proves the web logic only.

### F-17 · P3 · Security hygiene (outside the repo)
The Firebase service-account key and the Telegram token were exposed in earlier chats. Telegram is rotated. The Firebase key must be rotated and never written into files [A, user action].

## 4. Privacy review summary
- **Good [C]:** discovery is opt-in (both flags default false), presence is a coarse cell with a CHECK that it expires within one hour, rows cascade on user delete, matching requires the candidate to be active, discoverable, verified and not blocked or restricted, and dismissals and exposure are private and cascade.
- **Concerns:** F-03, F-04, F-11. Account-deletion completeness across every discovery table was **not** audited. The cascades visible in 0021 and 0029 are good signs only.

## 5. Not-yet-audited areas (explicitly not done)
Each needs its own pass: the introduction state machine against the DB (unit tests exist and pass, which is not an audit); graph traversal bounds and query plans; the recommendation scorer (`opportunities`) and its feedback loop; outbox, push and notification-preference semantics; OAuth state and PKCE; CSRF; rate-limit coverage on every route; account export and deletion; moderation and reports; deep links; service worker caching; the offline path; every button's handler; accessibility; all RLS policies against a live DB.

## 6. Missing test coverage [V from the tests directory]
- No tests of contact scans at 1, 1,000 or 10,000 contacts, permission denied or permanently denied, revoked permission, or network failure mid-scan.
- No test of antimeridian or boundary nearby behaviour.
- No performance, accessibility or screen-reader tests.
- No real-device or native-plugin tests.
- No test for Nearby relevance (none exists to test).

## 7. Prioritised roadmap

1. **Finish verification of the in-flight work:** get `access.e2e.mjs` to a completed pass (run alone, no tight timeout), then typecheck and the onboard, setup, home, polish, ux, trust and speed journeys. Fix F-02.
2. **P1 privacy:** F-03 (server-keyed tokens, honest copy) and F-04 (indexed hash column) as one migration, with a rollback and RLS.
3. **Contacts hardening:** F-05, F-06, the missing edge-case tests, and a permission-denied flow that does not re-ask.
4. **Navigation map:** write the old-to-new feature map, then fold Discover into Connections (F-10) with test updates.
5. **Nearby:** relevance ranking (F-07), cell geometry and antimeridian (F-08), move the sweep out of GET (F-09).
6. **Android:** F-11, a `google-services.json` builder step, then `PUSH_NATIVE=1`, then a real-device pass.
7. **Security:** F-13, F-14 (trace token storage and DB TLS default).
8. **Orb and Thread:** measure first (FPS and memory at 0, 1, 10, 50, 100 and 500 nodes), then accessibility and keyboard.
9. **The un-audited areas in section 5**, graph and introductions first.

## 8. Verified versus assumed — recap
- **Verified:** typecheck, 146 unit tests and the build pass; F-01, F-07, F-10, F-11 and the TLS and CSP facts; the hashing scheme in F-03.
- **Assumed or untested:** everything tagged [A], all Android behaviour, everything in section 5, and the post-fix `access.e2e` result.

## 9. Phase 2A status (implementation)

| ID | Status | Notes |
|---|---|---|
| F-01 / F-02 | **Fixed, e2e-verified** | Nearby is switched on before "here" is posted. `O.explainFailure` separates permission denied, API 403, network, invalid location and server failure; a 500 is never shown as a location problem (access e2e has all five). |
| F-03 | **Fixed** | Server-keyed HMAC tokens (`CONTACT_MATCH_KEYS`, versioned, rotatable), opted-in and verified members only, route and daily ceilings, no raw values logged. **Honest limit:** the value on the wire is still a guessable SHA-256 for anyone who can read the request. OPRF is the recommended next step. See `docs/contact-matching-security.md`. |
| F-04 | **Fixed** | Unique-index probes. 200,000 seeded users, 100 values: 90.8 to 131.8 ms before, 1.6 to 2.8 ms after (single machine, not a load test). |
| F-05 / F-06 | **Fixed** | Email and phone normalisation, phone only if opted in and verified, chunks of 100, retry and resume, partial results kept, skipped counts shown. Tests cover 0, 1, 250 and 10,000 contacts. |
| F-07 / F-08 / F-09 | **Fixed** | Relevance ranking with truthful reasons, cell boundaries, antimeridian and latitude scaling, expiry cleanup moved out of GET into `maintain()`. |
| F-11 | **Fixed in source, not device-verified** | `READ_CONTACTS` moved to the new `olora-contacts` plugin. The builder must add that plugin and the Play Console declaration. Contact Picker is not implemented. |
| F-12 | **Fixed** | Migration 0032 `push_outcome`; see `docs/security-infrastructure-review.md`. |
| F-13 | **Fixed for web** | `connect-src` narrowed to API, Supabase and update origins. |
| F-14 | **Open, blocked** | Production uses `no-verify`; needs the Supabase CA and a live check. |
| F-17 | **Open** | Rotation is yours to do. |
| F-10, F-15, F-16 | Later phases | Unchanged. |

Further defects found and fixed during 2A: a stale-loading state that left the finding screen on "Loading…"; the permission gate re-using one busy key, so "Look through my contacts" did nothing when permission was already granted; Home auto-scanning contacts without a tap (removed); the e2e runner not applying migration 0031; a race in `passAccess` when a journey had already pressed Continue. `users_email_format` confirms emails are always lowercase, which settles the earlier [A] item. The session token is kept in `localStorage`, as noted before.

### Directory and locked profiles (added after 2A)
`POST /v1/discover/directory` lists everyone who is available (active, chose to be findable, not blocked or restricted, not yourself), A to Z, 30 per page with an opaque cursor, optional name or `@username` filter, 240 requests per hour, verified email required as for search. Migration `0033_directory_index` adds the ordering index. **Locked profiles:** until two people are confirmed-connected, the profile card and name search show only name, picture, username and the contact/identity badges the owner chose to show; headline, location, note, affiliations, communities, mutual names and account age are withheld, server-side. Trade-off: two people with the same name can no longer be told apart by details, only by username and picture; the "other accounts use this name" notice stays. Not benchmarked at scale (the index is in place; no EXPLAIN run).
