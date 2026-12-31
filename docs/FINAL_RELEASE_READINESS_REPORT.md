# Final release readiness report (2026-12-06)

Environment: Node 22.23.5, PostgreSQL 16 (local), system Chrome, Linux sandbox. Everything marked "run" was executed on the final source in that environment.

## 1. Confirmed defects
1. **CI TLS step could never pass its own check.** The workflow ran `test:pgstore` (which excludes `tls.integration.test.ts`) and then grepped that log for the four TLS test names. Fixed (section 3).
2. **Suggestion rotation did not rotate.** The final sort in `discovery/opportunities.ts` ordered equal scores by name only, so with more than 12 equally relevant people the same 12 were always shown; the "least recently shown" tie-break applied only inside the SQL `LIMIT 300`. Found by the new rotation test (it failed before the fix). Fix: equal scores now sort by last-shown time (never shown first), then name. No weights changed.
3. Two type errors in my new tests, caught by `npm run typecheck` and fixed.
No other product defect was found by the new tests; no authorization check was weakened.

## 2. Files changed
CI: `.github/workflows/ci.yml`; `ci/tls-postgres.sh` deleted (obsolete; older historical docs still mention it). Source: `apps/api/src/discovery/opportunities.ts`. New tests: `apps/api/tests/pg/trust.evidence.privacy.integration.test.ts`, `discovery.privacy.integration.test.ts`, `introductions.consent.integration.test.ts`; `trust.evidence.integration.test.ts` type fix. Docs: `README.md`, `HANDOFF.md`, `docs/env-vars.md`, `docs/STAGING_RELEASE_CHECKLIST.md` (new), `docs/POST_REDESIGN_QUALITY_REPORT.md` (superseded banner), this report. CSS: one desktop centring rule for folds in `web/styles.css`. Screenshots in `docs/screenshots/after` recaptured.

## 3. CI workflow correction
Groups are now separate steps with separate logs: pgstore (`npm run test:pgstore`, minimum 267, from an actual run) and TLS (`npm run test:pgtls`, exactly 4, each of the four named tests must appear as `ok`). `assert-no-skips.sh` runs per group (zero failures, cancellations, skips). The TLS script starts its own throwaway server and certificates on 55433 and removes them on exit (trap); an `always()` step kills any leftover. A missing server or binaries exits 3 (NOT RUN), which fails the step; verified locally with a bogus `PG_BIN` (exit 3, assert fails). `database/run-pgstore-tests.sh` keeps the disposable-DB guard. `npm run test:pgtls` is unchanged. The service container is `postgres:16`; the workflow installs server binaries only if `initdb` is missing.
**Not verified on GitHub:** the workflow has not been run on GitHub Actions. The same command sequence was run locally (section 7). One CI-only risk: the runner's PostgreSQL binaries path/permissions for `initdb`; the step installs `postgresql` if absent.

## 4. Trust evidence privacy (new test, passes)
Contact on/off; identity on/off, expired, revoked; community membership (own switch, suspended community, left); community signal (opt-in, absent when the counterpart is unverified or new, "does not prove" wording, no count); affiliation (existing test: on/off, expired, revoked, suspended institution); connected viewer vs stranger (a locked profile shows only contact and identity); no composite score field; no leak of hidden evidence or the owner's email through profile, name search, directory and path-search endpoints (each asserted to answer 200); another member's `/v1/trust` never contains the owner's evidence. Fixtures are SQL rows written by the test; the product invents nothing.

## 5. Discovery privacy (new tests, pass)
Discoverability off, blocked (both directions), suspended account, permanent/temporary suspension, restricted profile all excluded; a finished temporary suspension no longer excludes. Private skills/interests are never a signal (including search); published ones carry `selfDeclared: true`. Dismissal holds at 89 days and ends at 91; expired feedback stops affecting selection; reset restores. Rotation independent of sign-up date (after fix 2). Search and suggestions expose no email, phone, id or hidden connection; mutual connections appear only as a count and only when the owner allows it.
Performance/indexes: the relevant tables have primary keys and the partial indexes from migrations 0011, 0029, 0033, 0035. The candidate query is bounded (`LIMIT 300`) but scans discoverable users; it was **not load-tested** beyond a 320-account test. Ranking weights unchanged.

## 6. Introduction consent (new tests, pass)
Three accounts over HTTP: connector consent then recipient consent, neither skippable nor actable by another party; recipient unseen and un-notified until the connector agrees; declines at each stage are final and the recipient learns nothing of a connector decline; cancel only by the requester and only while open; expiry enforced server-side and persisted (a past-due request is inserted directly because the DB forbids editing expiry); duplicate open request refused (409 DUPLICATE_OPEN) and no extra row; acceptance creates no relationship; blocks prevent creation or completion; outsiders get 404 and no notifications, payloads carry ids only. Account-level rule as implemented: the connector must accept introductions, the recipient must be discoverable and consents explicitly; confirmed connections are unaffected by the account switch. Per-connection permission (`PUT /v1/connections/:id/permission`) was not separately exercised in these new tests.

## 7. Test totals (final source; each group separate)
| Group | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | clean |
| Unit | `npm test` | 259 pass, 0 fail, 0 skipped |
| DB | `npm run test:db` | PASSED (apply, constraints, rollback, re-apply) |
| PostgreSQL store | `npm run test:pgstore` | 267 pass, 0 fail, 0 skipped (workflow-equivalent run with `assert-no-skips.sh`: OK) |
| TLS | `npm run test:pgtls` | 4 pass, 0 skipped; the four named tests each `ok`; no leftover server |
| Browser E2E | `bash apps/api/tests/e2e/run-e2e.sh` (all 26 journeys) | 26/26 PASSED |
| Screenshots | `E2E_ONLY=shots` | PASSED, 300 files |
| Build | `npm run build` | ok (warns: legal env vars unset, expected for a non-production build) |
| Action inventory | `node scripts/audit-actions.mjs .` | nothing missing |
Not run: GitHub Actions; staging checklist; physical devices; screen readers. Each group was run once (the pgstore and TLS groups twice); no flakiness data. Legal gate checked separately: production-style build without the variables exits 1; with placeholder values the pages render them.

## 8. GitHub Actions result
Not executed.

## 9. Environment variables
See `docs/env-vars.md`, section "Production classification". Required for production: `DATABASE_URL`, `DATABASE_SSL`, `NODE_ENV=production`, `API_BASE_URL` (web build), `CONTACT_EMAIL` and `GRIEVANCE_OFFICER_NAME` (production web build; never `ALLOW_MISSING_LEGAL=1`); conditional: `DATABASE_CA_CERT` or `NODE_EXTRA_CA_CERTS` with `verify`, mail provider variables, Supabase, `CONTACT_MATCH_KEYS`, push, `TRUST_PROXY`. No values are committed. Rendering of the values on the legal pages was checked; legal sufficiency was not and is not claimed.

## 10. Staging checklist
`docs/STAGING_RELEASE_CHECKLIST.md` (16 steps, all unexecuted, human actions marked). No deployment was performed.

## 11. Accessibility limitations
Automated and scripted checks only. No screen-reader testing, no real-device text-scaling or switch-control testing.

## 12. Android / iOS / push
Not validated: Android app, iOS, browser push (VAPID) and native push (FCM) on real devices, OTA updates.

## 13. Recommendation: **CONDITIONAL GO** (web, staging first)
Conditions before production: (1) CI green on GitHub Actions at least once; (2) the staging checklist executed and recorded, including backup restore and TLS against the real database CA; (3) real contact and grievance details set and the legal pages reviewed by a qualified person; (4) a screen-reader pass. Native apps and push: NO-GO until tested on devices. Passing local tests does not make the project production-ready.
