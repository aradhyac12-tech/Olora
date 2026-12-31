# OLOra — Gate 4–6 Validation and Release Hardening Report

Date: 2026-12-05. Source: `olora-p0-p1-regression-tests.zip` (the latest archive; no older archive used).
All results below were executed in this session unless marked **NOT TESTED**. Raw logs were captured locally (typecheck, unit, db, pgstore, e2e, guard, build).

## 1. Environment

| Item | Value |
|---|---|
| OS | Ubuntu 24.04.5 LTS, Linux 6.18 x86_64 (cloud sandbox) |
| Node | v22.23.5 (meets `engines` >=22.18) |
| npm | 10.9.9 |
| PostgreSQL | 16.15 (Ubuntu apt build), local, disposable DB `olora_test` on localhost:5432 |
| TLS PostgreSQL | throwaway PG16 on :5441 with a throwaway CA (`ci/tls-postgres.sh`) |
| Browser for E2E | Google Chrome for Testing 158.0.8127.88 via `E2E_CHROMIUM_PATH` — Playwright's own Chromium download (cdn.playwright.dev) is **blocked** by this sandbox's network allowlist |

`npm ci` succeeded; `package-lock.json` sha256 identical before and after install (verified with `sha256sum -c`).
No production credentials or databases were used. Supabase/Render/Vercel connectors were not touched.

## 2. Commands executed

```
npm ci
npm run typecheck
npm test
DATABASE_URL=postgres://olora_test:***@localhost:5432/olora_test npm run test:db
eval "$(bash ci/tls-postgres.sh)"; npm run test:pgstore
E2E_CHROMIUM_PATH=/usr/bin/google-chrome npm run test:e2e        (plus E2E_ONLY=... reruns, see §4)
npm run build
node database/db-safety-guard.ts   (8 hostile DATABASE_URL values, §3)
```

## 3. Results (actual totals)

| Suite | Result | Tests | Skipped | Wall time |
|---|---|---|---|---|
| typecheck | **PASS** after fix (was 1 error, TS2345 in `phone.integration.test.ts:212`) | – | – | – |
| `npm test` | **PASS** | 258/258 | 0 | ~7 s |
| `npm run test:db` | **PASSED** (0001–0037 apply, constraint tests, rollback, re-apply, RLS files) | – | – | 10.7 s |
| `npm run test:pgstore` (first run, no TLS env) | FAIL | 246 pass / 1 fail | **4 skipped (TLS)** | 2m49 |
| `npm run test:pgstore` (after fixes, TLS PG up) | **PASS** | 251/251 | **0** | 2m53 |
| `npm run test:pgstore` (session 2, + authz.crossuser) | **PASS** | 255/255 | 0 (4 TLS ran) | 2m36 |
| `npm run test:pgstore` (session 3) | **PASS** | **259/259** | **0** (4 TLS ran) | 2m39 |
| `npm test` (session 3) | **PASS** | **259/259** | 0 | ~7 s |
| `npm run test:e2e` (session 3, full run) | 22 journeys PASS in sequence, stops at `notif` (same environment issue); `cookie` PASS separately | – | – | 12m05 |
| `npm run test:e2e` | **23 of 24 journeys PASS**; `notif` FAILS (see below) | – | – | 5m37–9m16 per full run |
| `npm run build` | **PASS** (warnings: CONTACT_EMAIL, GRIEVANCE_OFFICER_NAME unset) | – | – | <1 s |

E2E journeys passing in this environment: signin, passkeystate, nav, onboard, access, session, directory, xss, contacts, relationships, trust, orb, notices, speed, polish, gestures, admin, update (one full run), then ux, engage, setup, home (E2E_ONLY rerun) and cookie (E2E_ONLY rerun).
**notif: FAIL** — waits for "blocked for Olora in this browser". The string exists (`web/webpush.js:52`), and it is shown only when the browser reports notification permission `denied`. The substitute Chrome 158 doesn't report that state the way Playwright's bundled Chromium does. That is likely environment-specific, but it is **unproven**: it must pass in CI with the bundled browser.

DB safety guard (Phase 1.6 / Phase 3), all REFUSED before any SQL:
supabase.co host; `olora_prod_test` (production word despite "test"); `olora%5Ftest%2525` (double-encoded); `?host=` redirect param; remote IP without exact confirmation; Supabase pooler host; `contest` (no whole disposable token); target equal to `PRODUCTION_DATABASE_URL` written as `LOCALHOST.` + `%5F` (canonicalization of case, trailing dot and percent-encoding works). Plus the 24 existing guard unit tests inside the 258.

## 4. New regression tests and outcomes (real PostgreSQL 16)

| Test | Outcome |
|---|---|
| Contact-token creation racing with email change (`contactMatch.integration`) | PASS |
| Email/phone opt-out racing with token creation | PASS |
| All four SMS/Telegram capability combinations | **FAILED first** (test read `caps.phoneVerification` but the response is `{capabilities:{…}}`) — fixed; now also asserts the webhook secret is absent. PASS |
| SMS verification racing with Telegram confirmation | PASS |
| SMS code consumption racing with phone replacement (8 iterations) | PASS |
| Session revocation + push-registration removal rollback | PASS (unit + pg) |
| Stale-cookie clearing and retry | PASS (unit; `cookie` e2e PASS) |
| **New (session 2)** `authz.crossuser.integration.test.ts` — outsider vs another member's introduction (read/list/5 transitions; requester/target cannot act for the connector) | PASS |
| New — plain member and anonymous refused 9 staff/review/moderation/admin routes with real target ids; the 2 scoped queues return nothing of other members | PASS |
| New — sessions per account: logout / logout-all / forged token never affect another account; `/v1/me` echoes no token | PASS |
| New — no password, bearer token, verification code or raw email in audit tables (trust_audit_events, audit_events, verification_events, relationship_audit_events, moderation_actions) or refusal bodies; asserts the scan is non-vacuous | PASS |
| **New (session 3)** contact matching — verification revoked while a token is being created (deterministic: the insert is observed blocked in `pg_stat_activity` before the revocation commits) | **FAILED first (real bug, below)** → PASS; mutation-checked |
| New — account deactivated while a token is being created (same technique); upkeep skips deactivated accounts and backfills after reactivation | PASS |
| New — role matrix: moderator, identity reviewer and analyst each refused on all 8 admin routes with VALID bodies; no restriction or role change; admin positive control; cross-role checks (moderator/analyst ≠ reviewer, reviewer/moderator ≠ analyst) | PASS |
| New — the real Fastify request log (production logger config) carries no OAuth code/state, bearer token, password, verification code or raw email | **FAILED first (real bug, below)** → PASS; mutation-checked |
| New unit — `scrubUrl` (values redacted, names kept, malformed input safe) | PASS |
| TLS verify (right CA / wrong CA / no CA / no-verify) | PASS — previously **skipped**, now executed |

## 5. Bugs found and fixes

1. **P0 security — Telegram webhook secret leaked.** `GET /v1/capabilities` spread `d.capabilities` into the response, which included `telegramSecret`, to every signed-in member. Anyone could then forge Telegram webhook calls (e.g. confirm phone ownership). Fix: explicit allow-list in `apps/api/src/trust/routes.ts`. Regression assertions in the capability-matrix test. **Mutation-checked:** re-adding the spread → test fails (0/1); fix → 1/1. **Action required: rotate the production Telegram webhook secret**, because it was exposed by any deployed build.
2. Typecheck error in `phone.integration.test.ts` (unknown → string).
3. Capability-matrix test read the wrong response envelope.
4. E2E `session` flake (~1 in 4): `page.reload()` raced the app's own `history.go()` after a 401. Test now waits for the app to settle. 10/10 isolated runs pass after the fix.
5. E2E contrast audit false positive: it measured text inside a **closed** `<details>` (Chrome 158 keeps a box via content-visibility). Audit now skips closed-details content, except `<summary>`. The open state measured ~8:1 in isolation.
6. **Orb missing detent haptics, three root causes, all fixed (web/orb.js):**
   (a) a crossing within 70 ms of the previous tick was *dropped*; it is now *deferred* (pending flag), so spacing stays ≥70 ms and no crossing is lost;
   (b) the landing frame cleared `userTurning` before that frame's detent check ran, so a throw that settled in one slow frame never ticked. Now: draw → detent → land, keeping the tick → landing order;
   (c) the front person was only *sampled* once per frame, so under load a whole person-to-person turn between two frames went unseen. Crossings are now counted from the yaw travelled (each person is in front at `atan2(-x, z)`). The front is recorded when the finger starts turning, not at the touch, so a plain catch stays silent.
   Evidence with `ORB_CPU_THROTTLE=4` (CDP CPU throttling, simulated main-thread load): before 4/6 → after (a) 5/6 → after (b) 7/8 → after (c) **8/8**; unloaded **3/3**; `gestures` journey PASS. The catch assertion now records the touch time and requires exactly one grab and nothing after it. Coast ticks timestamped *before* the touch are allowed because the orb really is still turning. Haptics and visuals are unchanged, and no assertion was loosened.
6b. **Contact-matching race on verification revocation (Phase 3).** The token insert re-checked the email verification with `EXISTS` but did not lock the row. A revocation in flight deleted the verification, and its trigger deleted the tokens. The concurrent insert waited on the unique index, then inserted a token for the revoked value once the revocation committed. Read-time matching re-verifies, so nobody was ever returned through it, but an orphan token survived and nothing cleaned it up. Fix: `FOR SHARE` on the verification row in the insert's re-check (`apps/api/src/discovery/finding.ts`), the same as the phone branch. Reproduced deterministically before the fix (`1 !== 0`); removing only the lock makes the test fail again.
6c. **OAuth code in production logs (Phase 4).** Fastify's default request serializer logs the full URL. The Instagram callback `GET /v1/identities/instagram/callback?code=…&state=…` therefore wrote the OAuth code and state to the log at the default level `info`; only the authorization header was redacted. Fix: a request serializer in `buildApp` that keeps the path and parameter names and redacts every query value (`scrubUrl`), for all routes. Reproduced first through the real log stream; reverting the fix makes the test fail again. **Action: purge or restrict retained production logs that contain `instagram/callback?code=`.**
7. Stale `ux` E2E expectation ("Switched on when you allow it" no longer exists in the source) updated to the current heading.
8. CI (below).

## 6. Database migrations
0001–0037 (up), constraint tests, full rollback and re-apply: PASSED on PG 16.15. Supabase's PG17: **NOT TESTED**.

## 7. CI
`.github/workflows/ci.yml` changes: unit minimum 143→259, PG minimum 162→259 (measured, session 3); explicit check that all four TLS tests ran and passed; **every** E2E journey from the runner's `ALL` list must report PASSED (it used to check 8 of 24); production `npm run build` step; E2E screenshots uploaded on failure; timeout 15→30 min (measured sum exceeds 15). Node 22.18.0 meets the requirement; the PG service has a healthcheck plus an explicit wait. The YAML parses.
**GitHub Actions run: NOT RUN** (no repository/push in this session). CI is not claimed green.

## 7b. Performance (Phase 5) — `scripts/bench-api.ts`
Real app + PG 16.15, in-process inject (app + DB time, no network), 201 members, 20 connections, 10 introductions, 100 opted-in contacts, 10 warm-up + 200 timed iterations, two runs (ms, run 1 / run 2):

| Operation | p50 | p95 |
|---|---|---|
| GET /v1/me | 0.69 / 0.49 | 1.61 / 1.11 |
| GET /v1/introductions | 1.39 / 1.47 | 2.52 / 2.87 |
| GET /v1/trust | 4.43 / 4.28 | 6.79 / 6.36 |
| GET /v1/insights/week | 1.18 / 1.42 | 2.77 / 3.08 |
| GET /v1/search (2-hop path) | **45.15 / 41.00** | **66.48 / 55.06** |
| matchContacts (100 hashes) | 3.44 / 1.81 | 4.77 / 3.29 |

Path search is ~10× the rest. It walks the graph inside a snapshot transaction, and its cost grows with graph size. This is not a defect at this size, but **profile it (round-trips per hop) on a production-sized graph before launch**. Not measured: concurrency/throughput, network latency, a production-sized dataset.

## 8. Staging — NOT TESTED
Same-site API host, CORS/CSRF, Google OAuth callback, passkeys, cookie expiry/logout/logout-all/multi-device, provider-CA TLS: no staging credentials or host were available. Production cookie sessions remain **off**.

## 9. Android — NOT TESTED
No Android SDK or device. Native project generation, release signing, keystore session storage, passkeys, push, deep links, contacts permission, haptics, OTA update/rollback and install/upgrade were not executed.

## 10. Remaining blockers
- `notif` E2E must pass with Playwright's bundled Chromium (CI).
- First green GitHub Actions run; staging checks; Android checks.
- **Rotate the Telegram webhook secret**; purge or restrict logs containing Instagram OAuth codes.
- Not done: a policy-by-policy RLS review; path-search profiling at production scale; load/concurrency testing; Orb frame/angle trace export (Orb verified by pass/fail under 4× CPU load only).

## 11. Release decision: **NO-GO**
All local suites now pass (unit 259/259, PG 259/259 with TLS, 23/24 E2E with the 24th environment-dependent), and three security defects found during validation are fixed with regression tests. Still open: rotating the leaked Telegram secret and purging logs, no CI run, no staging, no Android.
