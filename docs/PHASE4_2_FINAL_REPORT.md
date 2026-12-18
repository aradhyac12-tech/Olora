# OLORA Phase 4.2 final report: fail-closed security, worker isolation, scan integrity

Date: 2026-12-10. Continues from Phase 4.1. Nothing was applied to any real database. Node v22.23.5 locally (Render runs 22.18.0), PostgreSQL 16 on a throwaway local cluster.

## Decision: CONDITIONALLY READY FOR STAGING
Staging only, and only once the conditions in "Deployment requirements" are met. Not production-ready: real ClamAV, real DNS, a non-owner application login and a staging run have not been exercised.

## 1. Root causes
| # | Problem | Cause |
|---|---|---|
| 1 | Worker could start after the schema check threw | `if (evidenceKey && (phase4 === null \|\| phase4.ok))`: `null` (check threw) was treated as OK. |
| 2 | A stale worker could finish someone else's scan | `complete()` matched on row id and `scanning` only; no ownership token. |
| 3 | The application could pretend to be the scanner | The Phase 4.1 guard trusted a transaction flag any SQL session can set. |
| 4 | Scanner address was judged by string, names by suffix | `isPrivateScannerHost` accepted names such as `x.internal` without resolving them; link-local (metadata) was allowed; connect resolved again (rebinding window). |
| 5 | Malformed files were labelled as malware | One reason (`malware_detected`) for every rejection. |
| 6 | clamd client trusted any reply | Unbounded buffer, idle-only timeout, no terminator check, unchecked writes. |

## 2. What changed
- **Startup (`server/evidenceBoot.ts`, `main.ts`)**: the scanner and retention scheduler start only when the schema check returns `ok === true`. Retry delays 15 s, 30 s, 1 m, 2 m, 5 m, 10 m (cap). Exactly one start. Distinct logs `db.schema_check_unavailable` and `db.migration_missing`. Never migrates. `/readyz` reports `evidence: <state>` (status code unchanged).
- **Claims (0046, `scanWorker.ts`)**: `scan_claim` token, one file per claim, `complete(claim, verdict)` requires token + attempt + live lease, otherwise `skipped`. Expired re-queue clears the token. Leases unchanged.
- **Privilege separation (0046)**: role `olora_scan_worker`; guard needs the flag AND role membership; column-level grants and RLS policies; `SCAN_DATABASE_URL` with its own pool; startup logs whether separation is on. Details and residual risk: `docs/PHASE4_2_SCANNER_PRIVILEGES.md`.
- **Network (`scanner.ts`)**: resolve all addresses per connection, all must be loopback / RFC 1918 / ULA, connect to the IP literal, fail closed. `CLAMD_ALLOW_PUBLIC_HOST` removed.
- **Reasons (`reasons.ts`, `scanWorker.ts`, `service.ts`)**: six stored reasons plus the `scanner_unavailable` class. The owner API shows only `file_rejected`.
- **ClamAV client**: 1024-byte reply cap, NUL-terminated single-line replies only, overall deadline, backpressure-aware writes, early-close and reset handling. 6 MB and 30 s limits unchanged.
- **Files**: new `server/evidenceBoot.ts`, `university/reasons.ts`, migration 0046 (+down), `database/roles/phase4_2_roles.example.sql`, `docs/PHASE4_2_SCANNER_PRIVILEGES.md`; changed `main.ts`, `app.ts`, `phase4Schema.ts`, `scanner.ts`, `scanWorker.ts`, `service.ts`, `trust/wire.ts`, the three test runner scripts, `ci.yml` (thresholds raised: unit 293 -> 322, pg 352 -> 375), `migration-state.sql`, `MIGRATIONS.md`, `STAGING_RELEASE_CHECKLIST.md`, `env-vars.md`, `PHASE4_1_CLAMAV_OPERATIONS.md` (marked correction). 0044 and 0045 were not edited. `PHASE4_1_FINAL_REPORT.md` was left as written: its statement that the 0045 flag protects scanner columns is superseded by 0046 (this report is the correction).

## 3. Migrations and grants
0043 -> 0044 -> 0045 -> **0046 (latest)**. 0046 up, down and up again were run on the throwaway database. Rollback deletes `scan_reason` and in-flight claims; back up first. Grants are listed in the privileges doc; the tests enumerate every public table and fail on any privilege outside the allow-list.

## 4. Tests (exact commands, local results)
| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | PASS |
| Unit | `npm test` | PASS 322/322 (was 293) |
| Migrations apply/constraints/rollback | `npm run test:db` | PASS |
| PG integration (store, scanner lifecycle, claims, roles, reasons, boot) | `npm run test:pgstore` | PASS 375/375 (was 352) |
| TLS | `npm run test:pgtls` | PASS 6/6 |
| Build | `npm run build` | PASS |
| Browser E2E | `E2E_CHROMIUM_PATH=/opt/pw-browsers/chromium-1243/real/chrome-linux64/chrome npm run test:e2e` | PASS 31/31 (section 6) |

New tests: `evidenceBoot` (9 unit + 4 PG: success, missing migration, query exception, outage then recovery, single start), `university.scanclaim` (7: stale A/B, expired lease, wrong token/attempt, duplicates, 4 concurrent workers), `university.scanroles` (8: real roles and logins; app cannot set scan state with or without the flag, cannot SET ROLE, disable triggers or RLS; worker can claim/complete/re-queue; worker cannot touch other columns or tables; reviewer behaviour unchanged; RLS/grants), `university.reasons` (4), `scannernet` (7), `scannerprotocol` (11, adversarial TCP servers), `reasons` (3).

## 5. Not run, blocked
- **BLOCKED**: real ClamAV (none available). The protocol tests prove the adapter against stubs only.
- **BLOCKED**: real DNS (no DNS in the sandbox); tests inject a resolver. Real name resolution inside your VPC is untested.
- **NOT RUN**: staging, KMS, Supabase roles, a non-owner application login against a hosted database, the real Android device paths.
- The test cluster superuser is a scanner "member", so the end-to-end journeys exercise the compatibility mode only; separation is proven by the dedicated role tests.

## 6. Browser E2E
PASS 31/31 journeys, exit 0 (same count as the Phase 4.1 baseline). Local Chromium 1243. A first run was cut off by my own 580 s timeout during the `update` journey (exit 124); it was re-run in full without a limit. The E2E server runs its scan worker as the database superuser, so it exercises compatibility mode, not separation.

## 7. Deployment requirements
1. Back up, apply 0044, 0045, 0046 on **staging** first; run `database/migration-state.sql`.
2. For real separation: a non-owner app login and a separate worker login (`database/roles/phase4_2_roles.example.sql`), `SCAN_DATABASE_URL` set, membership revoked from the app login. Watch for `scan.privilege_separation_on`.
3. A private clamd; confirm every address its name resolves to is private. Run the Phase 4.1 runbook and the Phase 4.2 checklist items.
4. Remove any `CLAMD_ALLOW_PUBLIC_HOST`.

## 7a. Key rotation
Unchanged from Phase 4.1 (`docs/PHASE4_1_KEY_ROTATION_OPERATIONS.md`). Rotation still works with the claim model (the existing rotation tests pass).

## 8. Risks
- If the application connects as the table owner (Supabase `postgres`) there is **no** in-database boundary. Compatibility mode is the default.
- The worker runs inside the API process: database separation, not process separation.
- CGNAT (Tailscale) scanner addresses are refused by design.
- Rejection reasons are recorded precisely for staff and audit; the owner sees only `file_rejected`.
- The unrelated Render and APK-build fixes earlier in this session (`render.yaml` single service, `scripts/fetch-ca.sh`, `!web/*.png`) are not part of this security phase.
