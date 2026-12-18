# Who Can Introduce Me

Warm-introduction discovery over a **contributed, consent-based** relationship graph. Not a social network.

**Status: Slice 0 + Slice 1 (graph core) + Slice 2 (introduction state machine/service, PostgreSQL-verified) rebuilt from the spec. The previous archive was NOT recovered.**
**Setup (Supabase, Google, Render, APK): see `SETUP.md`.** See `HANDOFF.md` for exactly what is and is not verified. PostgreSQL parts now verified on PostgreSQL 16 (see `HANDOFF.md`).

## Slice 4 — relationships, privacy, usernames (see `docs/`)
Users pick a unique username; others find them by exact username (only if discoverable) and send a connection request that the other side must confirm. An optional aggregate count of mutually confirmed Olora connections can be shown with explicit consent; it is not identity verification. Profile/privacy settings (private by default), connection management, blocks and reports are in the app. Docs: `relationships-api.md`, `privacy.md`, `threat-model.md`, `database-setup.md`, `env-vars.md`, `test-report-slice-4.md`, `known-limitations-and-next-milestone.md`, `identity-and-trust.md`. Run `npm run test:e2e` for the browser journey (needs Playwright + PostgreSQL).

## Layout (only what exists so far)
- `apps/api/src/graph/` — `types.ts`, `eligibility.ts`, `engine.ts` (bounded BFS), `memoryStore.ts`, `pgStore.ts`
- `apps/api/tests/` — unit tests (`node:test`), independent brute-force reference, `pg/` integration tests
- `apps/api/src/introductions/` — `stateMachine.ts` (pure), `service.ts` (transactional, idempotent, outbox)
- `database/` — `migrations/0001_graph_core`, `0002_introductions`, `0003_auth`, `0004_oauth_identities`, `0006_relationship_lifecycle` (+`.down`), SQL constraint tests, `run-db-tests.sh`
- `apps/api/src/server/` — Fastify app (`app.ts`), `config.ts`, `main.ts`
- `apps/api/src/auth/` — `password.ts` (scrypt), `service.ts` (register/login/sessions)
- `packages/contracts/` — placeholder (empty). `apps/web`, `packages/ui`, `packages/config` are **not created yet** (Slices 3–4+).

## Commands
Requires Node >= 22.18 (runs TypeScript natively; no build step in Slice 1).

    npm run typecheck        # tsc --noEmit (needs typescript + @types/node installed)
    npm test                 # unit tests, no database needed
    npm run db:up            # start PostgreSQL 16 (docker compose), port 55432
    npm run test:db          # apply 0001+0002, constraint tests, rollback, re-apply  (exit 3 = NOT RUN)
    npm run test:all         # typecheck + unit + test:db + test:pgstore (needs psql + running PostgreSQL)
    npm run test:pgstore     # resets schema itself; all PostgreSQL store/route tests EXCEPT TLS (needs DATABASE_URL + `pg`)
    npm run test:pgtls       # the 4 DATABASE_SSL=verify tests against its own throwaway TLS server (needs openssl + PostgreSQL server binaries; exit 3 = NOT RUN)
    npm run test:e2e         # browser journeys (Playwright/Chrome + PostgreSQL); E2E_SHOTS=<dir> E2E_ONLY=shots captures screenshots
    npm run build            # production web build (needs CONTACT_EMAIL and GRIEVANCE_OFFICER_NAME when REQUIRE_LEGAL=1 or on Vercel production)
    npm run db:down

The sandbox used to build this had no network, so `npm install` was not possible; `vitest`, `pg`, Fastify,
React etc. were **not** installed. Unit tests therefore use Node's built-in runner instead of Vitest.

## Run the API (Fastify)
    cp .env.example .env            # set DATABASE_URL (API_PORT, API_HOST, LOG_LEVEL optional)
    npm run db:up                   # PostgreSQL, then apply database/migrations/0001..0003 (*.sql, not *.down.sql) with psql
    export $(grep -v '^#' .env | xargs)
    npm run start                   # http://127.0.0.1:3000  (GET /healthz)
**Migrations: current through 0043** (see `docs/MIGRATIONS.md`; confirm a live database with `database/migration-state.sql`; never run `.down.sql` against staging or production). Older lines below that name only the first few migrations are historical.

Accounts and sessions (migration 0003): passwords are stored as salted scrypt hashes, session tokens only as SHA-256 hashes, sessions expire after 30 days and can be revoked.
- `POST /v1/auth/register` `{email,password(10-128),displayName}` -> 201 `{userId}` (403 SIGNUP_DISABLED when password sign-up is off, the production default; 409 EMAIL_TAKEN). New accounts are private (not discoverable, no introductions accepted).
- `POST /v1/auth/login` `{email,password}` -> `{token,userId,expiresAt}` (401 INVALID_CREDENTIALS, identical for unknown email / wrong password / inactive account).
- Everything else under `/v1` needs `Authorization: Bearer <token>`: `POST /v1/auth/logout`, `POST /v1/auth/logout-all`, `GET /v1/me`,
  `GET /v1/introductions` (list, `?limit=`), `GET /v1/search?targetId=<uuid>` (connectors who can introduce you, first hop only), `POST /v1/introductions`, `POST /v1/introductions/:id/transitions` (`{"action":"connector_accept|connector_decline|target_accept|target_decline|requester_cancel"}`), `GET /v1/introductions/:id`.
- Writes to introductions need an `Idempotency-Key` header (8-128 chars). Errors are `{"error":{"code":"..."}}` only.
- Register/login are limited to 10 requests/minute per IP (in memory, single instance; behind a proxy set Fastify `trustProxy` first).

## CI
`.github/workflows/ci.yml` (push to `main`, pull requests, manual dispatch) runs, on Node 22.18.0 with a `postgres:16` service container:
typecheck; unit tests (min 264); `database/run-db-tests.sh`; **PostgreSQL store tests** (`npm run test:pgstore`, min 291, its own log); **TLS tests**
(`npm run test:pgtls`, exactly 4, its own log, starts and removes its own throwaway TLS PostgreSQL and certificates); browser E2E (every journey in `ALL` must print PASSED); production web build.
`ci/assert-no-skips.sh` fails a group on zero tests, fewer than the minimum, any failure, cancellation or SKIPPED test. A missing TLS server exits 3 (NOT RUN), which fails the step.
**When you add tests, raise the minimums in the workflow.** This workflow has NOT been executed on GitHub by the author of this change; only its commands were run locally.
Logs are uploaded as an artifact on failure. Actions are pinned to major versions (not commit SHAs).


## Slice 5.3: Trust & Identity Center and network growth (current)

Four separate verification dimensions, profile authenticity, impersonation reporting with moderation and appeals, consent-based introductions to people outside Olora, invitation links, communities, privacy controls and an aggregate pilot dashboard. Not production-ready: Slice 5.2 (secure sessions and CSRF) is not in this codebase.

- Report: [`docs/slice-5-3-engineering-report.md`](docs/slice-5-3-engineering-report.md)
- [`docs/slice-5-3-api.md`](docs/slice-5-3-api.md), [`docs/identity-and-trust.md`](docs/identity-and-trust.md), [`docs/data-retention.md`](docs/data-retention.md), [`docs/database-setup.md`](docs/database-setup.md), [`docs/env-vars.md`](docs/env-vars.md), [`docs/threat-model.md`](docs/threat-model.md)
- [`docs/design-system.md`](docs/design-system.md): interface rules and components
- Staff roles: `DATABASE_URL=... node scripts/grant-role.mjs grant <email> <admin|moderator|identity_reviewer|analyst>`
- Local codes without a mail provider: `MAIL_PROVIDER=console` (never in production)
- `npm run test:db`, `test:pgstore` and `test:e2e` apply migrations 0001-0004, 0006, 0008, 0010, 0011. The Slice 0-4 text below is historical.

## Earlier milestone

Slice 4.7 focuses on client-side operation isolation, stale-response protection, OAuth callback state validation, and product/security documentation. See [`docs/slice-4-7-report.md`](docs/slice-4-7-report.md) for the exact changes, verification results, and remaining release gates. Native URL scheme requirements are documented in [`docs/native-deep-links.md`](docs/native-deep-links.md).


## Phase 2G (partial)
Contact scanning is now independent of inbound discoverability; directory/community/search privacy fixes; whole-token search. Trust Core is **not** built yet. See `docs/phase-2g-report.md` for exactly what was and was not verified.
