# Phase 2G — remote validation, CI execution and release gate: STATUS REPORT

**Release gate: NOT PASSED.** This report lists only what was executed. Anything not listed under "Executed" was not run.

## CI
- GitHub Actions: **NOT RUN.** The session had no repository access (`gh` auth failed). The workflow file `.github/workflows/ci.yml` exists, but that is not a CI result. No run reference or commit exists, because the source is not a git repository.
- The local run used the same commands the workflow uses, against local PostgreSQL 16.15 plus a throwaway TLS PostgreSQL started by `ci/tls-postgres.sh` (a step added to the workflow so the 4 TLS tests execute instead of being skipped).
- Environment: Node 22.23.5, npm 10.9.9, psql 16.15, libphonenumber-js 1.13.18, Chromium headless-shell 1243 via `E2E_CHROMIUM_PATH`. CI uses Playwright's own browser and Node 22.18.0.

## Executed
| Check | Result |
|---|---|
| `npm ci` / typecheck | clean |
| Unit tests (`npm test`) | **189 / 189 pass, 0 skipped** |
| Migration tests (`database/run-db-tests.sh`) | pass, including apply 0021–0037, full rollback and reapply |
| pgstore tests against real PostgreSQL | **237 / 237 pass, 0 skipped** (`ci/assert-no-skips.sh` minimum 162) |
| Production build | ok; `dist/phone-lib.js` present. Built with `ALLOW_MISSING_LEGAL=1`, so legal contact values are unset. |
| Phone parser (libphonenumber-js) | one parser for server and browser; server vs browser parity test over all countries' example numbers; unknown region returns `nocode`; nothing is inferred from IP |
| Browser e2e (Playwright) | see below |

### Tests that failed and were repaired (no test removed, no count lowered)
- `run-db-tests.sh`: the rollback ran before 0021+ were applied. Harness gap; added an apply loop.
- pgstore: directory tests assumed the member was findable, but `findable_by_name` defaults to false (the real privacy default). The harness now takes an explicit `findable` option.
- pgstore: the community insert lacked `type`, `description` and `join_method`.
- pgstore: the address-book test expected FORBIDDEN, but the intended gate is `CONTACT_NOT_VERIFIED` and needs no inbound opt-in.
- unit: two tests were stale after the library change (`contactScan.test.ts` did not load the library; the OTA plugin list wrongly counted a pure-JS dependency).
- e2e: directory and nav journeys assumed onboarding makes a person listed by name; listing is opt-in, so a `listable()` helper was added.
- e2e: the access journey expected a contacts prompt at sign-in; the app asks only when the person taps the contacts button.
- e2e: the contacts journey was written against an older screen (explainer step, "Check emails" button, details folding) and was updated.

### Product bug found by e2e and fixed
The contacts region picker showed "Australia (+undefined)", because my library change dropped the calling codes. Fixed in `web/contacts.js`; a unit test now requires a name and a numeric code for every region.

### Browser e2e results (local, 23 journeys)
- Passed: signin, nav, onboard, access, session, directory, xss, contacts, relationships, trust, notices, speed. Orb also passed 3 of 3 when run alone or after relationships or trust.
- **FAILED: orb in the full-suite run, twice** (haptic landing and "ticks as people pass" timing). It passes in isolation, so this looks load- or timing-related, but the cause is unconfirmed. It is not marked as passed.
- **FAILED: polish (contrast and tap size)** on the Nearby-and-contacts screen. Tap size is fixed in CSS (summary now 44px). **Dark-mode contrast of the "What is sent" list (1.96–2.72:1) is NOT fixed.** Two CSS attempts did not help; the cause is not yet found.
- **NOT RUN after polish:** gestures, admin, update, ux, engage, setup, home, notif, cookie.
- The e2e total is therefore not green, and the e2e gate is **not met**.

## NOT DONE (no evidence exists; do not treat as passing)
- Validation of 0037 on clean disposable DBs beyond the migration suite; review of `database/apply-0037.sql`; confirmation that the app detects a missing migration.
- The 20-case Unicode parity fixture run and documentation of acceptable differences.
- Concurrent-transaction race tests (opt-out vs rebuild, verification vs opt-out, replayed SMS and Telegram, reveal budget, and so on).
- Capability reporting tests for every SMS/Telegram configuration combination (configuration validity vs operational readiness).
- Direct-to-API discovery regression review, performance measurements, and the security/RLS/log review.
- Android: **NOT TESTED.** The Contact Picker vs `READ_CONTACTS` and Play policy documentation review was not done.
- Trust Core was not started.

## Remaining blockers
1. Run GitHub Actions on a real push or PR (needs repository access and your approval, since a push triggers CI and possibly a Vercel preview).
2. Resolve the orb timing failure and the dark-mode contrast finding, then finish the remaining e2e journeys.
3. Complete every item under NOT DONE.
4. Owner items from earlier work: `GRIEVANCE_OFFICER_NAME` and `CONTACT_EMAIL` in Vercel; apply `apply-0031-0035.sql`, `apply-0036.sql` and `apply-0037.sql` on the live DB; VAPID env vars on Render; a same-site API host for cookie sessions (the cookie sessions code is OFF by default); Keystore is not implemented.
