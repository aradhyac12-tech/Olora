# Production security and release validation: TLS, cookie sessions, migrations, CI (2026-12-09)

**Release decision: CONDITIONAL.** Code, tests and documentation are ready for a controlled staging deploy. It is not production-ready. Every staging item is NOT RUN (no staging database, Render service, DNS, CA or Supabase project was available). GitHub Actions was not executed. Conditions are listed in `docs/STAGING_RELEASE_CHECKLIST.md`.

## Changed files
- Config/security: `render.yaml` (DATABASE_SSL=verify for prod and a new staging service, SESSION_COOKIE off in prod / on in staging, staging uses its own Supabase vars), `apps/api/src/server/config.ts` (production refuses non-verify DB TLS unless `ALLOW_UNVERIFIED_DB_TLS=1`).
- Tests: `apps/api/tests/pg/tls.integration.test.ts` (+2 NODE_EXTRA_CA_CERTS tests), `apps/api/tests/db.diagnostics.test.ts` (+1), `apps/api/tests/server.test.ts` (production tests set verify), `apps/api/tests/e2e/cookiesplit.e2e.mjs` (new), `support.mjs` (setBase/setMailBase, browser args), `e2eServer.ts` (extra CORS origin from env), `run-e2e.sh` (journey added, extra origin).
- CI: `.github/workflows/ci.yml` (unit min 285, pgstore min 310, TLS group 6 named tests).
- Database: `database/migration-state.sql` (new, read-only).
- Docs: `docs/MIGRATIONS.md` (new), `docs/STAGING_RELEASE_CHECKLIST.md`, `docs/env-vars.md`, `docs/tls-rollout.md`, `docs/session-cookie-migration.md`, `docs/UNIVERSITY_EVIDENCE_OPERATIONS.md`, `README.md`, `HANDOFF.md`, and a "superseded" banner on 9 historical reports that named 0039 or earlier as latest.
- Not touched: discovery profile transaction, cursor pagination, loader, auth architecture, UI, dependencies, any database.

## Commands run (Node v22.23.5, PostgreSQL 16 on 55432) and results
| Command | Result |
|---|---|
| `npm ci` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm test` | 285/285, 0 skipped |
| `npm run test:db` | PASSED (apply, constraints, rollback, re-apply, RLS file) |
| `npm run test:pgstore` | 310/310, 0 skipped |
| `npm run test:pgtls` | 6/6, 0 skipped (separate group, own TLS server on 55433) |
| `npm run test:e2e` | 31/31 journeys PASSED incl. load, explore, cookie, cookiesplit |
| `npm run build` | exit 0 |

## Findings
- TLS: wrong CA refused, missing CA refused, no downgrade (tests 2, 3, 6); right CA via `DATABASE_CA_CERT` or `NODE_EXTRA_CA_CERTS` connects (1, 5). Proven against a throwaway CA only, not Supabase.
- Cookies: verified in a real browser over https with same-site split hosts and the real web build. Not verified: real DNS/CA, Google sign-in, passkeys on a real domain, Safari/Firefox. Android stays bearer.
- Test-environment note: split hosts use `*.localhost` because this sandbox resets TLS for other made-up names.
- Migrations: 0043 is the latest; 0040 and 0042 must both be applied; 0043 is the RLS/grant step to run on Supabase.

## Unresolved blockers (owner actions)
CA certificate and `DATABASE_CA_CERT` on staging then production (set before deploying the new blueprint, or the API cannot reach its database); staging Supabase project and Render service; same-site API DNS; real-browser cookie checks; Google and passkey checks; migrations 0038-0043 on staging with `migration-state.sql`; devices for push/Android; backup/restore; first GitHub Actions run.
