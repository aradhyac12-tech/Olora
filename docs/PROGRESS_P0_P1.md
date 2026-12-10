# Progress: P0/P1 — current status (updated 2026-12-05, Gate 4–6 session)

> The section below this header is historical (written in an environment without PostgreSQL or node_modules).
> Current, executed status: see `docs/GATE_4_6_RELEASE_REPORT.md`. Summary: typecheck clean; unit 258/258; test:db PASSED;
> pgstore 251/251, 0 skipped (TLS tests now executed); E2E 23/24 journeys pass (notif environment-dependent); CI minimums now 258 / 251.
> Items 1–2 (DB guard, session revocation) are validated on real PostgreSQL 16. Release decision: NO-GO.

# Progress: P0 database guard + P1 session revocation (items 1-2 of the master prompt)

Environment of this run: Node 22.23.5, NO PostgreSQL, NO node_modules (fastify/pg/playwright absent), no network. Everything needing those is NOT RUN.

## Confirmed defects
1. run-pgstore-tests.sh / run-e2e.sh / run-db-tests.sh ran *.down.sql against any DATABASE_URL with no check.
2. AuthService.logout swallowed DB errors; logoutAll returned 0 on error.
3. Cookie-clear hook cleared the cookie on ANY status for cookie logout (including 503).
4. web/app.js `out` caught every error and wiped the local session anyway.

## Files changed / added
database/db-safety-guard.ts (new); database/run-pgstore-tests.sh, database/run-db-tests.sh, apps/api/tests/e2e/run-e2e.sh (guard before first psql, exit 4 = REFUSED);
apps/api/src/auth/service.ts; apps/api/src/server/app.ts; apps/api/src/server/status.ts (UNAVAILABLE: 503); web/app.js (message + sign-out only after server success or 401);
apps/api/tests/dbSafetyGuard.test.ts, sessionRevocation.service.test.ts, sessionRevocation.routes.test.ts, support/fakeSessionPool.ts (new).

## Executed here (actual results)
- node --test apps/api/tests/dbSafetyGuard.test.ts -> 24 tests, 24 pass, 0 fail
- node --test apps/api/tests/sessionRevocation.service.test.ts -> 10 tests, 10 pass, 0 fail
- bash -n on the three scripts: OK; node --check web/app.js: OK

## NOT RUN (needs dependencies)
sessionRevocation.routes.test.ts (needs fastify), npm run typecheck, full npm test, pgstore, db tests, all e2e, CI.
CI minimum unit-test counts (143 / 162) in .github/workflows/ci.yml must be re-measured after `npm test` runs; not changed.

## Not started
Items 3-11 (sign-in options, reduced motion, CI edits, Orb flake, dark contrast, full E2E, cookie-migration doc, final ZIP verification).
Known side effect: sign-out unregisters push before the server call; if revocation fails the device must re-register push.
