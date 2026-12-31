# Trust Core final report (2026-12-11)

Consolidation, not expansion. No score, ranking, reputation, new tab, new table, new service or new API family was added.

## Files changed
- `apps/api/src/trust/overview.ts`: `buildClaims`, `claimSummary` (pure).
- `apps/api/src/trust/routes.ts`: `/v1/trust` now also returns `claims` and `summary` and includes phone and education status.
- `apps/api/src/trust/affiliation.ts`: `institutionSuspended` on the owner's own view.
- `web/trust.js`, `web/styles.css`: "Your verifications" list and "What others can see" preview.
- Tests: `apps/api/tests/trust.claims.unit.test.ts` (5), `apps/api/tests/pg/trust.claims.integration.test.ts` (5). CI pgstore minimum 382 → 387.
- Docs: `TRUST_CORE_BASELINE_AUDIT.md`, this file.
- No database change. No migration.

## What the UI now shows
Every claim: title, exact status (Verified, Pending, Not verified, Expired, Revoked, Rejected, Unavailable), what was checked, method, issuer category, verified and expiry dates, visibility, and a "What this does not prove" line. The summary is two counts, labelled as not a score. Unavailable is never shown as pending (identity with no review process is "Unavailable").

## Requirement status
| Requirement | Status |
|---|---|
| Phase 0 audit document from source | PASS (written; duplicates listed) |
| Trust overview, same three sections, no new tabs | PASS |
| Exact statuses, never unavailable-as-pending | PASS (unit + PostgreSQL) |
| Email/phone never labelled identity | PASS |
| Phone integrated, no second implementation | PASS (reads existing service) |
| Identity state machine, 3 checks, 24-month expiry | PASS (existing tests, re-run in full suite) |
| Name-change invalidation | PASS (existing tests) |
| IDENTITY_MANUAL_REVIEW investigated, not enabled | PASS (default false is deliberate; needs reviewers and procedure) |
| Affiliation wording; email does not claim enrolment | PASS (unit) |
| Suspended institution hidden from others | PASS (new PostgreSQL test) |
| Education levels not collapsed | PASS (unit + existing) |
| Two-reviewer confirmation, evidence encryption/quarantine/grants | PASS (existing PostgreSQL suites) |
| Public projection hides expired/revoked at once | PASS (new PostgreSQL test for identity expiry) |
| Private/revoked/expired affiliation absent from card and search | PASS (new PostgreSQL test with a connected viewer). Recommendations, Atlas and Introduction Bridge code contains no affiliation query at all (grep), so nothing can leak there |
| Appeals independent, audit append-only | PASS (existing tests) |
| Concurrent reviewer decisions | PASS for identity approval (new test: one winner, one audit event); other paths PARTIAL (evidence grants and appeals covered by existing tests) |
| OWASP ASVS 5.0 audit | PARTIAL: reviewed roles, RLS use, evidence access and rate limits by reading; no formal ASVS checklist run |
| Real ClamAV, staging, non-owner DB login, SCAN_DATABASE_URL separation | BLOCKED (none available here). Evidence scanning is NOT production-ready |
| Browser E2E | PASS: every journey run one at a time in the final state (the single all-in-one run stopped once on a timing flake in `university`, fixed with a longer wait; and found stale expectations in `quality`, `relationships`, `ux`, updated) |

## Test results (this session)
- `npm run typecheck`: clean.
- `npm test`: 327 pass, 0 fail.
- `bash database/run-pgstore-tests.sh`: 387 pass, 0 fail (real PostgreSQL 16).
- `npm run build`: ok.
- `E2E_ONLY=<journey> npm run test:e2e`: PASS trust, a11y, a11y2, polish.
- Staging: NOT RUN.

## Deployment limitations and remaining blockers
Identity checks stay unavailable until reviewers, a procedure, conflict checks and independent appeal handling exist. Evidence uploads need the key, a real ClamAV, migrations 0044–0046, a verification_reviewer, role separation and a staging run. Not production-ready while those are unverified.
