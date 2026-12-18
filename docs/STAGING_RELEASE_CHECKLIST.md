# Staging release checklist

Run against a STAGING project and a STAGING database only. Never run destructive migrations, rollbacks or the test suites against production (the test scripts refuse non-local databases through `database/db-safety-guard.ts`). Nothing here deploys automatically; every step marked **(human)** needs someone with access to the hosting accounts. None of these steps has been executed by the author: they are not done until someone ticks them.

Record for each step: date, who, build/commit, result.

1. **Migrations in order (human).** Back up first (step 14). Apply `database/migrations/*.sql` (non-`.down`) in numeric order, plus the matching `database/supabase/*` RLS files on Supabase. Never apply `.down.sql`.
2. **Migration status.** Run `database/migration-state.sql` (read-only) and confirm every row is `t`; the latest migration is **`0043_university_tables_rls`** (0040–0043 are all required; see `docs/MIGRATIONS.md`). On Supabase also run `database/supabase/audit_rls.sql` (zero rows). Rehearse 0039 ( its legacy-account rules on a copy of real data first: accounts with discoverability off stay private and get a one-time notice). Run `database/audit-live-rls.sql` on Supabase and confirm the data API roles cannot read tables.
3. **Database connectivity and TLS.** API starts with the real `DATABASE_URL`, `DATABASE_SSL=verify`, and `DATABASE_CA_CERT` or `NODE_EXTRA_CA_CERTS`. The DB health check reports OK. Confirm a wrong CA is refused.
4. **Accounts.** Sign up (email code arrives), sign in, sign out, "sign out everywhere"; a revoked session gets 401 on the next request.
5. **Session mode.** Bearer: token never appears in logs. Staging runs `SESSION_COOKIE=on` with a web build made with `WEB_SESSION_COOKIE=1` and `API_BASE_URL` on a host in the same site as the website (see the matrix below). Production stays `SESSION_COOKIE=off` until this passes; `only` is not switched on in this release.
6. **Visibility and discovery privacy.** With two test accounts: discoverability off hides from search and suggestions; private skills/interests are not matched; hidden evidence (contact, identity, community) is not shown to a stranger.
7. **Block and report.** Block removes mutual visibility and ends the connection; a report reaches the moderation queue; a restricted account disappears from suggestions.
8. **Introductions, three accounts.** Request, connector consent, recipient consent, accept; repeat with decline at each stage, cancel, and expiry. Confirm acceptance does not create a connection and the recipient learns nothing from a connector decline.
9. **Export and deletion.** Export contains only the caller's data. Delete a test account and confirm it is gone and its address is not reusable if permanently blocked.
10. **Rate limits and errors.** Exceed sign-in and search limits: 429 with the documented code; error bodies contain codes only.
11. **Restart and reconnection.** Restart the API and, separately, the database; the API recovers without manual action and sessions survive.
12. **Logs.** Search a sample of staging logs for passwords, tokens, OAuth codes/state, verification codes, contact values and private profile fields; none may appear.
13. **Legal pages.** Production-style build with the real `CONTACT_EMAIL` and `GRIEVANCE_OFFICER_NAME` (no `ALLOW_MISSING_LEGAL`). Open privacy, terms and data-deletion pages; check the values are correct. Legal review is separate.
14. **Backups (human).** Confirm automated backups exist, take a manual backup before step 1, restore it into a scratch database, and check row counts.
15. **Push and native (physical devices, human).** Browser push (VAPID) and native push (FCM) on real devices; Android install/update. Not covered by any automated test.
16. **Accessibility (human).** Screen reader pass (VoiceOver/TalkBack/NVDA) over the four tabs, introduction flow and Trust Center.

## Execution status (updated 2026-12-06)
No staging environment (staging API, staging database, staging Supabase project or staging hosting account) was available to the author, and no credentials for one were provided. Using a real project from here would risk touching live data, so none was touched. **Nothing below was verified on staging.** "Local evidence" means a test against a throwaway database on the author's machine; it is NOT staging verification.

| # | Item | Staging status | Local evidence (not staging) |
|---|---|---|---|
| 1 | Database migrations | NOT RUN (BLOCKED: no staging DB) | `npm run test:db` applies, tests, rolls back and re-applies all migrations locally |
| 2 | Real database TLS verification | BLOCKED (no staging DB / CA) | `npm run test:pgtls`: 4 tests against a throwaway server and CA only |
| 3 | Signup, login, logout, session revocation | NOT RUN | e2e journeys `signin`, `session`, `passkeystate` |
| 4 | Profile visibility | NOT RUN | pg + e2e tests |
| 5 | Discovery privacy | NOT RUN | `discovery.privacy`, `discovery.directory.parity` PG tests |
| 6 | Trust evidence visibility | NOT RUN | `trust.evidence*` PG tests |
| 7 | Connection-level permission | NOT RUN | `connections.permission` PG tests |
| 8 | Account-level introduction permission | NOT RUN | `introductions.consent`, `connections.permission` |
| 9 | Three-party introduction lifecycle | NOT RUN | `introductions.consent` PG, e2e `quality` |
| 10 | Block and report | NOT RUN | existing PG and e2e tests |
| 11 | Account export and deletion | NOT RUN | existing PG/e2e tests (`access`, `setup`) |
| 12 | Rate limits | NOT RUN | existing route tests |
| 13 | API restart and database reconnection | NOT RUN | no automated test in this repository restarts the database |
| 14 | Log privacy | NOT RUN | unit tests for the request-URL scrubber only; no staging log sample was inspected |
| 15 | Backup and restoration | NOT RUN (BLOCKED: no backup system access) | none |

To execute: follow the numbered steps above against staging, record date, tester, commit and result per row, and change a row to PASS only with that record.


## Phase 1–3 staging matrix (2026-12-09)
Local evidence is NOT staging evidence. Nothing below marked NOT RUN was executed, because no staging database, Render service, DNS, CA certificate or Supabase project was available. Fill in date / person / commit when you run each step.

| # | Area | Status | Local evidence (not staging) | Exact manual action |
|---|---|---|---|---|
| 1 | Database TLS and CA | **NOT RUN** | `npm run test:pgtls` 6/6: right CA connects, different CA refused, no CA refused, `NODE_EXTRA_CA_CERTS` right/different CA; production config refuses non-`verify` | Download the provider CA (Supabase: Database settings, SSL). Set `DATABASE_CA_CERT` (PEM) or `NODE_EXTRA_CA_CERTS` on **olora-api-staging**, `DATABASE_SSL=verify` (already in render.yaml). `/readyz` ok; logs free of `SELF_SIGNED_CERT_IN_CHAIN`. Then give a deliberately wrong CA and confirm `/readyz` reports `reason=tls`. Repeat on production only after this passes. |
| 2 | Migration state and RLS | **NOT RUN** | `database/migration-state.sql` verified locally | Apply 0038–0043 to the staging database in order; run `migration-state.sql` and `supabase/audit_rls.sql`. |
| 3 | Registration, sign-in, revocation | **NOT RUN** | e2e `signin`, `session`, `access` (local) | Real email provider: sign up (code arrives), sign in, sign out, sign out everywhere, old token gets 401. |
| 4 | Cookie persistence and CSRF | **NOT RUN** (on real hosts) | e2e `cookiesplit` (https, same-site split hosts, real build) and `cookie` PASSED locally | DNS: `api-staging.<domain>` CNAME to the Render staging service + custom domain; staging web on the same site (e.g. `staging.<domain>`). Web build: `API_BASE_URL=https://api-staging.<domain> WEB_SESSION_COOKIE=1`. API: `SESSION_COOKIE=on`, `CORS_ORIGINS=https://staging.<domain>`. In a real browser: DevTools shows `__Host-olora_session` HttpOnly, Secure, SameSite=Lax, no Domain; `localStorage['wcim.session']` has no token; sign-in, reload, second tab, logout, logout-everywhere. Repeat in Safari and Firefox. |
| 4a | Google sign-in on cookies | **NOT RUN** | none (needs a real Supabase project) | Staging Supabase project with the staging web URL as redirect; sign in with Google; confirm the cookie is set once and the page keeps no token. |
| 4b | Passkeys on cookies | **NOT RUN** | none on real domains (e2e RP ID is `localhost`) | `WEBAUTHN_RP_ID` = the staging web host; register and sign in with a passkey; confirm cookie set. |
| 5 | Discovery visibility and blocking | **NOT RUN** | PostgreSQL tests and e2e `directory`, `explore`, `trust` (local) | Two or three staging accounts: discoverability off hides; block removes mutual visibility; Explore Show more never shows a blocked or hidden person. |
| 6 | Three-party introductions | **NOT RUN** | e2e `relationships`, pg tests (local) | Three accounts: request, connector consent, recipient consent, accept; decline at each stage; cancel; expiry. |
| 7 | Evidence access and deletion | **NOT RUN** | pg tests (single-use grants) (local) | Synthetic evidence only: reviewer download works once and a second use of the grant fails; delete account, evidence destroyed. Schedule the sweep (`docs/UNIVERSITY_EVIDENCE_OPERATIONS.md`). |
| 8 | Contacts and nearby permissions | **NOT RUN** | e2e `contacts` (local) | Real phones: deny and grant contacts and location; nothing is read before consent. |
| 9 | Push and Android | **NOT RUN** | none | Physical devices: VAPID web push, FCM native push, APK install and update. Android keeps **bearer** auth; Keystore-backed storage is not implemented and not device-tested. |
| 10 | Backup and restore | **NOT RUN** | none | Manual backup before migrating; restore into a scratch database; compare row counts. |

## Phase 4 additions (all NOT RUN until done on staging)
- [ ] Apply 0044 on staging; confirm `job_runs` exists and RLS is on the new tables.
- [ ] Run a real clamd, set `EVIDENCE_SCANNER=clamd` + `CLAMD_HOST`; upload the EICAR test string: expect `rejected`; a clean PDF: expect `clean`; stop clamd: expect `scan_failed`/quarantined, never reviewable.
- [ ] Set `EVIDENCE_ENCRYPTION_KEYS`, run a rotation, confirm 0 remaining and a download still opens.
- [ ] Check `/v1/university/admin/jobs` shows `evidence_scan` and `university_retention` recent.
- [ ] Confirm nearby returns 429 after 60 queries in an hour.

## Phase 4.1 additions (all NOT RUN until done on staging)
- [ ] Apply 0045 after 0044; confirm `database/migration-state.sql` shows the 0045 row `true` and the API log has no `db.migration_missing`.
- [ ] Follow the runbook in `docs/PHASE4_1_CLAMAV_OPERATIONS.md` (clean file, EICAR, timeout, outage, recovery, backlog). Record clamd version and signature date.
- [ ] Confirm `CLAMD_HOST` is a private address; confirm the clamd port is unreachable from the public internet.
- [ ] Key rotation dry run on staging only, per `docs/PHASE4_1_KEY_ROTATION_OPERATIONS.md`; do not retire a key until `GET /v1/university/admin/keys` says safe.
- [ ] Alert rules exist for log events `scanner.outage`, `job.overdue`, `db.migration_missing`.
- [ ] Decide the open product question in `docs/PHASE4_1_CONTACT_NEARBY_HARDENING.md` (verified contact before sharing an area).
- [ ] Run `npm run test:e2e` in CI (needs the Playwright browser, or `E2E_CHROMIUM_PATH`).

## Phase 4.2 additions (all NOT RUN until done on staging)
- [ ] Back up staging, then apply 0044, 0045, 0046 in that order (0046 is the latest). `database/migration-state.sql`: every row `true`. API log: no `db.migration_missing`, no `db.schema_check_unavailable`.
- [ ] Create a NON-OWNER application login and a separate scan-worker login (`docs/PHASE4_2_SCANNER_PRIVILEGES.md`, `database/roles/phase4_2_roles.example.sql`); set `DATABASE_URL` (app) and `SCAN_DATABASE_URL` (worker). Log shows `scan.privilege_separation_on`, never `scan.app_role_can_impersonate_scanner`. **If the app still connects as the table owner (Supabase `postgres`), separation is not real; record that as a known gap.**
- [ ] `/readyz` shows `evidence: running`. Take the database away and bring it back: `evidence: waiting_schema_unavailable` then `running`, exactly one worker (no duplicated scan events).
- [ ] Real clamd on a PRIVATE address only (`CLAMD_ALLOW_PUBLIC_HOST` is gone). Resolve the name from the API host and confirm every address is private. Clean file, EICAR, stop clamd, and the Phase 4.1 runbook, plus: a corrupt PDF, a PDF with JavaScript and an encrypted PDF are rejected with `invalid_document_structure`, `active_content_detected`, `unsupported_file_type` (never malware).
- [ ] Kill a worker mid-scan on staging; after the lease expires another worker completes it; the first worker's result is logged `evidence.scan.stale_claim` and changes nothing.
- [ ] Key rotation dry run per `docs/PHASE4_1_KEY_ROTATION_OPERATIONS.md` (unchanged).
- [ ] Alerts: `scanner.outage`, `job.overdue`, `db.migration_missing`, `db.schema_check_unavailable`, `scan.app_role_can_impersonate_scanner`, `evidence.processing.start_failed`.
