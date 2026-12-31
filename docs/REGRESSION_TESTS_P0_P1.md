# P0/P1 regression-test additions — 2026-12-05

This note records the additional regression coverage added to the `gates0-3` archive. It does not claim a PostgreSQL or release-gate pass.

## Changes

### Contact matching: stale-token rebuild after email change

`apps/api/tests/pg/contactMatch.integration.test.ts` now includes a deterministic interleaving test. It pauses `FindingService.ensureTokens()` after the initial read of a verified email, changes the account email (which fires the token-deletion trigger), then resumes token creation. The expected invariant is that the token derived from the old address is not recreated.

`apps/api/src/discovery/finding.ts` now revalidates the exact current email/phone value, its verification state, active-account state, and live channel opt-in in the token INSERT statement. The statement takes share locks on the settings/user rows and, for phone tokens, the current verified phone row. This closes the stale-read/reinsert window exercised by the new email-change test while retaining the existing opt-out locking behavior.

### Phone-provider capability matrix

`apps/api/tests/pg/phone.integration.test.ts` now exercises all four combinations: neither provider, SMS only, Telegram only, and both. It checks the aggregate capability, per-provider status, member-facing availability fields, and whether the corresponding delivery/link endpoint is available or correctly refuses with `DELIVERY_UNAVAILABLE`.

### Phone-verification concurrency

The phone integration suite now races SMS verification against Telegram confirmation and asserts one verification-history transition. It also races SMS-code consumption against replacing the saved number, asserting that the replacement number never remains verified using a code sent to the old number.

## Validation performed in this environment

- Node 22.16.0 syntax checks passed for the changed TypeScript files and the web client syntax check passed.
- Bash syntax checks passed for the destructive DB and E2E harness scripts.
- The non-subprocess database-guard tests selected by name passed: 20/20.
- TypeScript typecheck was attempted but could not start because this archive has no `node_modules` and `@types/node` is unavailable (`TS2688`).
- PostgreSQL integration tests were not run: no `DATABASE_URL`/PostgreSQL service is available in this environment.
- Full unit tests, migration tests, full PostgreSQL tests, E2E, GitHub Actions, staging, and Android validation are not claimed as run here.

## Required next validation

Run `npm ci` with the repository's required Node version (>=22.18), then run typecheck and the full test suites against a disposable PostgreSQL 16 instance. In particular, the new interleaving tests must execute against real PostgreSQL; syntax checks are not a substitute for validating row-lock and trigger behavior.
