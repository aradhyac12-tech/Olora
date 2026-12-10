# OLORA product excellence pass — report (partial)

Date 2026-12-07. Local PostgreSQL 16 and headless Chromium only; no live deployment, no device.

## Implemented and verified locally
- **RLS / grants (brief §13):** migration 0043 enables row-level security (no policies = default deny) and revokes table privileges from `anon`/`authenticated` on the 14 university-verification tables, incl. `evidence_download_grants`. Migration test (test:db) applies, rolls back and re-applies it. Not verified on a live Supabase project.
- **Transactional consistency (brief §13), `discovery/opportunities.ts`:** `resetFeedback` did three deletes without a transaction; it is now one transaction. (`dismiss`/`feedback` are single writes and were left alone.)
- **Network insights (Atlas "Insights", partial):** `GET /v1/insights/network` + a collapsed "Network insights" panel in Connections: confirmed total, last 30/90 days, introduction-ready count, new connections per month (6 months), relationship types, shared communities. Only the viewer's own confirmed, non-blocked, non-revoked relationships; community counts include only people who chose to show membership. 2 PostgreSQL tests; panel rendered in browser journeys (a strict-CSP violation in my first version was caught by e2e and fixed by using `<meter>`).
- Tests run: pgstore 300/300 (full), test:db, unit 266 (earlier today), e2e relationships/nav/orb/a11y/ux. Not re-run after the last edit: full unit and full e2e.

## Already present, preserved (checked in code, not rebuilt)
Production DB TLS verification modes (`server/dbConfig.ts`); central discovery eligibility; deterministic recommendations with reasons, feedback, dismissal and exposure tracking; contact matching with HMAC tokens; nearby with 30-minute coarse areas; three-party introduction state machine; Web Push outbox; 3D Orb.

## NOT implemented (honest list)
Unified discovery rebuild with category filters; recommendation diversity/rotation/outcome metrics; Atlas "Explore Network" (second/third degree, expand/collapse, progressive loading, paths) and large-network rendering; accessible list alternative to the Orb beyond what exists; messaging subsystem (not inspected; no claim); notification duplicate/loop audit; Home redesign; profile skills/achievements; performance work and measurements; responsive sweep; screenshots.
## Deployment
Apply migration 0043 (and 0038–0042 if not yet applied) before deploying this build. The 0043 revoke is a no-op where the `anon`/`authenticated` roles do not exist.

## Update: Explore Network (Connection Atlas)

- **Implemented:** `GET /v1/network/explore` (`OpportunityService.explore`). Without `via`: people one step beyond your connections, ranked by shared connections, paged (limit max 50, offset max 500). With `via=<username>`: that person's own eligible connections, one step further (2nd degree from a connection, 3rd degree from a 2nd-degree person; no deeper).
- **Rules enforced in SQL:** targets pass `eligibleTarget` (active, discoverable, no block either way, no hiding restriction); every middle person passes `canConnectThrough` (accepts introductions, not suspended); people you already know are excluded. Unknown, hidden, blocked, or too-far `via` values all return 404.
- **Performance:** one set-based query per call (no per-node queries); expansion is on demand.
- **UI:** collapsed "Explore your network" card in Connections. List-based, so it works with screen readers. Shows degree and who the path goes through, "Who they know" expands one step, Back and Show more.
- **Verified:** 3 new PostgreSQL tests (`network.explore.integration.test.ts`) pass; typecheck and web build clean; relationships and a11y browser journeys pass.
- **Not verified / not done:** no dedicated browser e2e for the Explore card; no benchmark at 10k+ connections; no result caching; no graphical (node-link) view; community and depth filters are not implemented. Third-degree results reveal that your 2nd-degree contact knows the person, as existing mutual-connection features already do.

## Update: simpler Trust Center, non-blocking scripts, university form

- Trust Center: five tabs reduced to three (Verification, Education, Help). Verification now holds email, identity (hidden when this server cannot run identity checks), affiliation (nothing shown when no institution is set up) and the community signal. Help holds reports, restrictions and appeals, and history. Long explanatory paragraphs on the email card shortened. The Profile row and error messages say "Verification".
- Speed: every script except the first-paint script in `web/index.html` now has `defer`, so the page can paint before the ~700 KB of scripts finish parsing. Order is preserved. **Not measured:** no before/after timing was taken; the real cost on a slow phone is the size of app.js (175 KB), phone-lib.js (251 KB) and network.js (81 KB), which are still loaded up front.
- University form: programmes filtered by faculty; optional end year.
- Verified: browser journeys trust, ux, quality, speed, nav, a11y2, relationships, onboard, university pass.

---
# Focused correction pass (supersedes the three notes above where they differ)

Status words: **Implemented** = in the source. **Tested** = automated test run here (local PostgreSQL 16, headless Chromium, local test server). **Live-verified** = checked on heyolora.com or a real device. **Nothing in this pass is live-verified.**

## 1. Trust Center: exactly three tabs
- **Implemented, tested.** Tabs: Verification, Education, Help (`web/trust.js`: `SECTIONS`, `ALIAS`, `S.verification`, `S.help`).
- Verification: email (hidden when this server cannot send codes and the email is unconfirmed; always shown once confirmed), identity check (hidden when unavailable and never requested; shown if any status exists), organisation affiliations (existing ones always shown; the "Add an affiliation" card appears only when an approved institution exists), people-who-confirmed-me signal.
- Education: unchanged university architecture (records, faculty/programme, self-declared vs verified, evidence, appeals). Programmes now filtered by faculty; optional end year.
- Help: reports, restrictions, appeals, history. All backend actions unchanged.
- Old names (`overview, contact, identity, affiliation, community, people, privacy, safety, history, report, decisions`) map to a new tab through `ALIAS`; unknown names fall back to Verification. A bug I introduced mid-pass (Help had no renderer, so it silently showed Verification) was caught by the trust journey and fixed.
- Profile row, error messages and docs now say "Verification" / "Profile → Verification → Help". Docs changed: `identity-and-trust.md`, `ux-action-inventory.md`, `slice-5-4-ux-audit.md`, `PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md`. Old names remain only in historical report text in this file.
- Tests updated for real navigation (not just labels): `support.mjs` (`TRUST_MAP`), `trust`, `ux`, `quality`, `shots`, `speed`, `a11y2`, `nav` journeys. Keyboard test now tabs to and activates "Education" and checks focus stays on it.

## 2. Script loading
- Finding: **plain `defer` made first paint worse on a slow link.** All 14 deferred scripts downloaded in parallel with the stylesheet and took its bandwidth (FCP 700 ms to 1856 ms, throttled, signed-out; trace kept in this report's measurements file `docs/perf-results-plain-defer-attempt.json`).
- Implemented instead: `web/load.js`, a small ordered loader (synchronous `<script>` at the end of the body). It waits for the stylesheet (3 s fallback), then adds the scripts with `async = false`, which run in exactly the listed order; it guards against starting twice. `web/index.html` now has only `boot.js` and `load.js`. CSP is unchanged (same-origin external scripts, no inline script).
- The application starts when the last script has run (`olora:ready`), or at `DOMContentLoaded` when there is no loader (`web/app.js`, `web/update.js`). Starting at `DOMContentLoaded` alone would have run `render()` before later files existed; I hit that error (`Cannot read properties of undefined (reading 'view')`) and fixed it.
- `load.js` added to the offline shell (`scripts/offline-shell.mjs`) and the build file check (`scripts/build-web.mjs`); OTA bundles include every `.js` file automatically. Offline launch tested (speed journey). **Android/WebView: not tested on a device**; dynamically added scripts are standard and run from local assets, but this is unverified.
- No `async` on application scripts.

## 3. Lazy phone library
- Implemented in `web/contacts.js` (`ready()`, `fillCodes()`), `web/network.js`. `phone-lib.js` (250 KB) is no longer in the page. It is fetched once when the region picker is first drawn or when a scan that reads phone numbers starts. Concurrent callers share one promise; a failed load resets so the next call retries; a scan whose load failed says so and sends nothing. Email-only scans never load it. Nothing parses or guesses numbers while it is absent.
- Consumers traced: `normPhone` and `collect` (scan), `REGIONS` calling codes (picker), `ownRegion` (picker, scan). Server-side phone entry does not use the client library. `network.js` and other core files were not lazy-loaded.
- Tested: `phoneLazy.test.ts` (3: not loaded at start, 3 concurrent callers = 1 load, failure then retry), `phone.parity.test.ts` and `contactScan.test.ts` unchanged and passing, browser `load` journey (not fetched at start; two concurrent callers, one attempt; failed fetch then retry succeeds), browser `contacts` journey (scan through the fake Contacts plugin).

## 4. The E2E timeout: diagnosis
- Added failure diagnostics to every browser journey (`support.mjs`): journey, operation, current URL per person, console errors, failed requests with status, slowest API calls, screenshot; `run-e2e.sh` also prints database counts. No timeout was raised and no journey skipped.
- Three separate causes occurred, all mine or environmental, none a backend defect:
  1. Two runs overlapped on port 4173 (a leftover background run); the second talked to the first run's server. Environment.
  2. `trust.e2e` timed out waiting for `#affI`. Reproduced on purpose and captured: URL `/`, no console errors, API calls 23–97 ms, DB had 2 approved institutions. Cause: my first Verification layout hid the Add-affiliation card unless the person already had an affiliation (frontend rendering condition). Fixed to the specified rule.
  3. `trust.e2e` timed out waiting for "Profile hidden from others": the Help tab fell back to Verification (see section 1). Frontend routing bug, fixed.
- Also: `h1:text("Trust & verification")` selectors were stale after the heading rename; updated alongside the real rename.

## 5. Performance (measured)
Method: `apps/api/tests/e2e/perf.e2e.mjs` (run with `E2E_ONLY=perf`), headless Chromium, same machine, same server and files; OLD = previous index.html (blocking scripts, phone library up front) injected by a route; NEW = as shipped. 5 runs per cell, medians, ms. Phone-ish = CDP 1.6 Mbps down, 150 ms RTT, 4x CPU. Full data: `docs/perf-results.json`.

| profile | screen | cache | FCP old→new | LCP | DCL | app ready | JS KB | script exec | first API |
|---|---|---|---|---|---|---|---|---|---|
| unthrottled | signed-out | cold | 56→64 | 56→64 | 116→33 | 116→87 | 728→484 | 21→20 | 8→6 |
| unthrottled | signed-out | warm | 48→40 | 48→40 | 91→32 | 91→72 | 728→484 | 5→9 | 5→10 |
| unthrottled | signed-in | cold | 116→88 | 192→148 | 103→24 | 103→69 | 728→484 | 21→22 | 19→14 |
| unthrottled | signed-in | warm | 100→84 | 152→140 | 78→38 | 78→75 | 728→484 | 6→8 | 12→16 |
| phone-ish | signed-out | cold | 732→748 | 732→748 | 6690→739 | 6689→3633 | 728→484 | 97→80 | 160→160 |
| phone-ish | signed-out | warm | 684→696 | 684→696 | 6548→694 | 6548→3555 | 728→484 | 24→31 | 162→160 |
| phone-ish | signed-in | cold | 6632→3532 | 7008→3904 | 6606→706 | 6605→3512 | 728→484 | 96→87 | 172→173 |
| phone-ish | signed-in | warm | 6560→3444 | 6904→3816 | 6544→690 | 6544→3430 | 728→484 | 33→31 | 177→173 |

What the numbers support: on a slow connection the application is usable about 3 seconds sooner (signed-in first content 6.6 s to 3.5 s) and the 250 KB phone library is no longer downloaded at start. First paint on the signed-out page is unchanged (within noise). On a fast connection differences are within about 10–30 ms and some cells are slightly worse or better by noise; I do not claim an unthrottled improvement. Script execution time and the first API call are unchanged.
Limits: the test server sends no compression and no long cache headers, so "warm" is not a true cache hit (transfer sizes are identical) and real transfer sizes will be smaller on the hosted site; no real phone, no real network, Chromium only, 5 runs per cell. **Not live-verified.**

## 6. Tests executed (this pass)
- Unit: 273/273 (`node --test`), typecheck clean. New: `phoneLazy.test.ts` (3), `loader.test.ts` (4). CI minimum raised 266 to 273.
- PostgreSQL: `network.explore.integration.test.ts` 3/3 (earlier in this pass); no backend code changed in the correction pass, so the wider PostgreSQL suites were not re-run.
- Browser journeys passed after the final changes: load, contacts, speed (offline launch), trust, ux, nav, a11y2 (keyboard and labels), quality, relationships, onboard, signin, university, update.
- Not re-run after the final loader change: the other journeys (a11y, access, session, directory, xss, orb, notices, polish, gestures, admin, engage, setup, home, notif, cookie). They share the page start path, so a full `run-e2e.sh` is recommended before release.

## 7. Files modified or added in this pass
`web/index.html`, `web/load.js` (new), `web/app.js`, `web/update.js`, `web/contacts.js`, `web/network.js`, `web/trust.js`, `web/discover.js`, `scripts/offline-shell.mjs`, `scripts/build-web.mjs`, `apps/api/src/discovery/opportunities.ts`, `apps/api/src/trust/routes.ts` (Explore, earlier in this pass), tests: `apps/api/tests/phoneLazy.test.ts`, `loader.test.ts`, `pg/network.explore.integration.test.ts`, `e2e/load.e2e.mjs`, `e2e/perf.e2e.mjs`, `e2e/support.mjs`, `e2e/run-e2e.sh`, and the updated `trust, ux, quality, shots, speed, a11y2, nav` journeys; `.github/workflows/ci.yml`; docs listed in section 1; `docs/perf-results*.json`.

## 8. Remaining issues
- Android/WebView and real-phone behaviour of the loader and lazy library are untested.
- Heavy files (`app.js` 175 KB, `network.js` 81 KB) still load up front; compression and long-lived caching should be confirmed on the host.
- `PUT /v1/university/education/:id` still has no Edit screen.
- Notification sources other than the introduction outbox were not audited for duplicates.
- The Explore Network card has no browser journey of its own.

## 9. Deployment requirements
Apply migrations 0038 to 0043 on the target database before deploying the new API. Deploy the web build as a whole (`load.js` must ship with `index.html`; an old cached `index.html` still works because it lists the old scripts and `phone-lib.js` is still in the build). Confirm the host serves `load.js` and `phone-lib.js` with the same compression and caching as the other scripts. After deploy, verify on a phone: first load, the Verification / Education / Help tabs, a contact scan, and offline launch.

## Phase 1 — Correctness, pagination and loader reliability (2026-12-08)

**Files changed:** apps/api/src/discovery/opportunities.ts, apps/api/src/trust/routes.ts, web/discover.js, web/load.js, web/app.js, apps/api/tests/loader.test.ts, apps/api/tests/pg/discovery.save.concurrency.integration.test.ts (new), apps/api/tests/pg/network.explore.integration.test.ts, apps/api/tests/e2e/{explore.e2e.mjs (new), load.e2e.mjs, support.mjs, run-e2e.sh}, .github/workflows/ci.yml (unit minimum 284).

**1. save() race.** Root cause: the row was read outside the transaction client and without a lock, so concurrent partial updates overwrote each other (lost update). Fix: ensure row, `SELECT … FOR UPDATE` on the tx client, merge only supplied fields, update in the same tx. Tests: 4 PostgreSQL concurrency tests (skills/interests, visibility, partial, failed update) pass; negative control confirmed they fail without the lock.

**2. Offset pagination.** Root cause: OFFSET over a candidate set shifts as data changes and was capped. Fix: keyset cursor (opaque, list-bound, `LIMIT n+1`, explicit `nextCursor`, accurate `hasMore`), eligibility/permission/hidden/blocked rules re-checked on every request, legacy offset kept. web/discover.js uses the cursor (Back, Expand, Show more, retry). Tests: 6/6 PG tests including 560 candidates; explore browser journey passes.

**3. Loader.** Root cause: load.js marked ready without tracking per-script success. Fix: parallel preload, strictly sequential execution, per-script status and timeouts, dependency-failure detection, ready/`olora:ready` only after all scripts succeed, recoverable error UI, retry with a fresh URL (no duplicate init), CSP and offline compatible. Tests: 15 loader unit tests; browser journey simulates a failed core script then retry.

**Results (executed):** tsc clean; unit suite 284/284; all 28 browser journeys pass in the final run (load, explore, university … cookie).

**Not done / remaining:** performance re-measurement with the final loader did not complete (perf run was terminated at my time limit), so no performance-improvement claim is made. Earlier perf numbers in docs/perf-results.json predate the final loader. Phase 2 not started.

**Phase 1 performance re-measurement (executed with the final loader, local machine, "old" = pre-loader-rewrite baseline in the same run):** slow-4G/4x-CPU profile, time to app ready: landing cold 6701 → 3653 ms, warm 6595 → 3570 ms; signed-in home cold 6614 → 3548 ms, warm 6568 → 3477 ms (signed-in FCP 6640 → 3568 ms cold). Unthrottled: appReady 64–98 ms (old 80–128 ms). JS transfer 729 → 491 KB, phone library no longer fetched at startup. Local lab numbers, not field data.
