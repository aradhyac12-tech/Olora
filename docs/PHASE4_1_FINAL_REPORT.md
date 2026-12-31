# OLOra Phase 4.1: security integrity, privacy parity and operational completion (2026-12-09)

**Decision: CONDITIONALLY READY FOR STAGING. Not production-ready.** Everything here was proven on a local PostgreSQL 16 with test doubles. Nothing ran against staging, a real ClamAV, a KMS or any real database. The conditions are the staging checklist items in section 14.

## 1. Baseline and files inspected
Started from `olora-phase4.zip` (unit 289, pgstore 326, TLS 6; the Phase 4 e2e had NOT run: its browser was unavailable). Inspected: migrations 0044 (+down), `university/{scanWorker,scanner,evidence,service,jobs}.ts`, `server/main.ts`, `trust/{routes,wire,config}.ts`, `discovery/{eligibility,finding,opportunities,service}.ts`, existing PG tests, `tests/e2e/{e2eServer.ts,run-e2e.sh,university.e2e.mjs}`.
**Found in the baseline:** the trigger guarded only status, engine and scanned_at (attempts, lease, backoff, version, signature and error code were writable by any statement); no start-up check of the 0044 objects; rotation existed but nothing could run it; nearby allowed unlimited area changes; and, only discovered by running e2e this phase, **the `university` browser journey was broken by Phase 4's quarantine** (no scanner in the e2e server, so reviewers could never open a case).

## 2. Scanner metadata integrity: PASS
New forward migration **0045** (0044 untouched) replaces the guard: all nine scanner-owned columns change only inside the worker transaction; a clean or rejected scan is frozen even against the worker; attempts only +1 on claim or reset to 0 by operator re-queue; lease only while scanning; signature only on rejected; scanned_at only on finished scans; inserts must start with no scan metadata; a rejected file can never become reviewable. `university.scanmeta.integration.test.ts` (7 tests): ordinary updates of every column refused; forged clean, version, signature, lease and attempts refused (with and without the worker flag); finished scans frozen; insert smuggling refused; the real worker still completes claim, clean, reject, retry, fail and operator re-queue; reviewer open and decision work after a genuine clean scan. Negative control: with 0045 replaced by a no-op, 3 of the tests failed. Two existing Phase 4 tests that wrote scanner state with ordinary SQL were corrected to use the worker flag (they were exercising exactly what is now forbidden). **Residual:** the flag is a convention inside the application's database role; someone able to run arbitrary SQL as that role can set it. Separate roles for the worker would close this (not done).

## 3. Migration start-up guards: PASS
`server/phase4Schema.ts`. At start-up checks the 10 scan columns, `evidence_scan_events`, `job_runs`, function `wcim_evidence_scan_guard` (and that it is the 0045 body), and trigger `evidence_scan_guard` (present and not disabled). Missing items are logged once as `db.migration_missing` with the exact objects and migration files, repeated at most hourly while unchanged, and `db.phase4_schema_ok` once on recovery. With anything missing the scan worker and university sweep are NOT started and the log says the scanner is not operational. Migrations are never run by the API; readiness/health behaviour is unchanged; a failed check is a warning and does not block start. 4 PG tests drop each object inside a rolled-back transaction.

## 4. Discovery privacy coverage: PASS
5 PG tests across every discovery surface; see `PHASE4_1_DISCOVERY_PRIVACY.md`. No leak found.

## 5. Contact and nearby adversarial coverage: PASS (as tested)
5 PG tests plus one new control (12 distinct areas per day per account). See `PHASE4_1_CONTACT_NEARBY_HARDENING.md`. **Cooperating accounts are not stopped**; recommended follow-ups listed there are a product decision.

## 6. Key rotation operations: PASS (local)
Admin-only `POST /v1/university/admin/rekey` and `GET /v1/university/admin/keys`; bounded, audited, row-locked, verifies the new ciphertext first, records failures by id and code, never deletes keys, never scheduled, never accepts or returns keys. 5 PG tests: access control and no-key-input, bounded success with audit, corrupted/wrong-key/missing-key partial failure leaving rows byte-identical, concurrent runs rotating each file exactly once and an interrupted run resuming, retirement safety. See `PHASE4_1_KEY_ROTATION_OPERATIONS.md`. KMS envelope encryption remains **BLOCKED**.

## 7. ClamAV: BLOCKED / NOT RUN (real integration); readiness PARTIAL
No ClamAV exists here, so no real scan was performed and none is claimed. Added: private-network enforcement in production, start-up health log with version, an outage monitor (`scanner.down`, alertable `scanner.outage`, `scanner.recovered`), an admin re-queue route for permanently failed scans, and the operator runbook (`PHASE4_1_CLAMAV_OPERATIONS.md`). Unit-tested: host policy and monitor timing (2 tests) on top of the 4 Phase 4 wire-protocol tests.

## 8. File validation assessment: PARTIAL (hardened, no new library)
Current validation is byte-level: magic bytes, PDF trailer/xref/root, a refusal for active content and encryption, indicators for embedded files and edits; nothing is parsed, rendered or decoded server-side, so there is no parser or image-decoder attack surface and no decompression-bomb risk on the server (files are capped at 6 MB; regex work is linear, tested against 6 MB hostile inputs under 3 s).
**Weaknesses found and fixed:** active-content and encryption names hidden with `#xx` escapes (`/J#61vaScript`) evaded the patterns; now matched on a decoded copy; `/RichMedia`, `/XFA`, `/SubmitForm`, `/ImportData`, `/GoToR`, `/GoToE` added; compressed object streams (which hide objects from byte patterns) are now flagged `pdf_has_object_streams` for the reviewer. 2 unit tests.
**Remaining and not fixable by byte patterns:** content inside compressed streams; polyglot files (valid as one type, hostile as another); malicious images that exploit a viewer's decoder; PDFs that are valid but misleading. Controls: the malware scan (BLOCKED until real), the human reviewer, and download as an attachment with a fixed content type.
**Library decision:** no PDF/image parsing library was added. Parsing hostile files in the API process would add attack surface (PDF libraries have had code-execution CVEs) for little gain because nothing here renders. If stronger checks are wanted later: a separate sandboxed worker (no network, CPU/memory/time limits, fail closed) or a content-disarm service, after a written threat model; that is a deployment decision. Not done.

## 9. Migrations added
`0045_evidence_scan_metadata_guard.sql` (+ `.down.sql`, local harness only). No other schema change; the movement budget reuses `rate_limit_buckets`. Wired into `run-db-tests.sh`, `run-pgstore-tests.sh`, `run-e2e.sh`, `migration-state.sql`, `MIGRATIONS.md`.

## 10. Commands run and results (Node v22, PostgreSQL 16 on :55432)
| Command | Result |
|---|---|
| `npm run typecheck` | PASS (exit 0) |
| `npm test` | PASS 293/293, 0 skipped |
| `npm run test:db` | PASS (apply 0001..0045, constraints, rollback, re-apply) |
| `npm run test:pgstore` | PASS 352/352, 0 skipped (includes the discovery privacy, evidence lifecycle, key rotation, contact and nearby, start-up guard groups) |
| `npm run test:pgtls` | PASS 6/6 |
| `npm run build` | PASS |
| `npm run test:e2e` | PASS 31/31 journeys (every journey in the CI list reported PASSED), run with `E2E_CHROMIUM_PATH` pointing at the installed Chromium 1243 |
| ClamAV real scan, KMS, staging deploy | NOT RUN (BLOCKED: no infrastructure) |
CI minimums raised to unit 293, pgstore 352 (not lowered). The Playwright browser in this sandbox is build 1243 while the installed Playwright wants 1255; the e2e harness already honours `E2E_CHROMIUM_PATH`, which I pointed at the installed Chromium 1243. In CI use the standard `npx playwright install --with-deps chromium` then `npm run test:e2e`.

## 11. Test changes worth knowing
- The e2e server now runs the REAL scan worker with a test-only scanner double (clearly labelled in `e2eServer.ts`), because without a scanner every upload stays quarantined by design.
- One nearby test flaked once and passed on 10 later runs; not reproduced, cause unknown (suspect a timing assertion in the burst test). Watch it in CI.

## 12. Remaining infrastructure dependencies
A private ClamAV service with signature updates; Render alert rules for `scanner.outage`, `job.overdue`, `db.migration_missing`; a decision on KMS; Playwright browsers in CI.

## 13. Remaining risks
Real scanning unproven; worker flag is not a separate database role; byte-level PDF checks cannot see inside compressed streams; cooperating accounts can still probe nearby areas; backups predating a key rotation need the old keys; evidence rows from before 0044 are quarantined until scanned.

## 14. Staging instructions
Apply 0044 then 0045 on staging; run `database/migration-state.sql`; follow `STAGING_RELEASE_CHECKLIST.md` (Phase 4 and 4.1 sections) and the ClamAV runbook; set `EVIDENCE_SCANNER=clamd`, a private `CLAMD_HOST`, and `EVIDENCE_ENCRYPTION_KEYS`; run `npm run test:e2e` in CI; record results. Do not call anything production-ready from this report.
