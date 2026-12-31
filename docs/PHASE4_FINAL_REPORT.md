# OLOra Phase 4: discovery privacy hardening and university evidence security (2026-12-09)

**Decision: CONDITIONALLY READY FOR STAGING, with e2e to be re-run first. Not production-ready.** Everything below was proven only on a local PostgreSQL 16 with test doubles; nothing ran on staging, a real clamd, a KMS, or a real database.

## 1. Executive summary
Evidence uploads are now quarantined and fail closed until a genuine scan result; keys can be rotated; retention is scheduled and observable; nearby has a tight limit; discovery parity across surfaces found no leak.

## 2. Files changed (main)
Migration 0044 (+down); `university/{scanner,jobs,scanWorker,service,evidence}.ts`; `trust/{config,wire,routes}.ts`; `server/main.ts`; tests: `university.scan`, `discovery.parity.phase4`, `nearby.phase4` (PG), `scanner.test.ts`; CI minimums (unit 289, pgstore 326); docs listed below.

## 3-9. Per-area status
| Area | Status | Notes |
|---|---|---|
| Baseline | PASS | PHASE4_BASELINE.md |
| Discovery parity (5 states x 8 surfaces, concurrency) | PASS | no leak found; affiliation-visibility, community, explanation and intermediary parity not separately tested: PARTIAL |
| Contacts / nearby | PARTIAL | nearby limit + test added; per-account limit only |
| Evidence quarantine/scan state machine, DB guard, clean gate | PASS (local) | negative control done |
| Real malware scanning | PARTIAL / BLOCKED | clamd adapter tested at protocol level with a double; no real clamd run. Default is fail-closed |
| Retention, holds, observability | PASS (local) | sweep newly scheduled hourly |
| Key rotation | PASS (local) | keyring + rekey job tested |
| KMS envelope encryption | BLOCKED | needs a KMS decision/account |
| Verification trust model | PARTIAL | code audit, no inaccuracy found, few new tests |
| File content validation | PARTIAL | no filename in upload; scanner only |

## 10. Validation (Node 22, PG16 :55432)
| Command | Result |
|---|---|
| typecheck | PASS |
| npm test | 289/289, 0 skipped |
| test:db | PASS |
| test:pgstore | 326/326, 0 skipped |
| test:pgtls | 6/6 |
| build | PASS |
| test:e2e | NOT RUN: the first journey (load) could not start because this sandbox's Playwright expects chromium build 1255 but only 1243 is installed (no code failure reached). The last clean e2e run (31/31) predates the Phase 4 changes |
| Staging deploy, real clamd, KMS, production DB | NOT RUN |

## 11. Residual risks
Existing evidence rows are not backfilled clean; they stay unreviewable until scanned. Keys are env secrets, not KMS. Nearby limit is per account. Throwaway-account probing relies on signup limits.

## 12. Docs
PHASE4_BASELINE, _DISCOVERY_PRIVACY, _CONTACT_NEARBY_SECURITY, _UNIVERSITY_EVIDENCE_SECURITY, _ENCRYPTION_KEY_ROTATION, _VERIFICATION_TRUST_MODEL; updates to env-vars, MIGRATIONS, STAGING_RELEASE_CHECKLIST, migration-state.sql.

## 13. Before staging
Apply 0044, run real clamd, set the keyring, work the Phase 4 section of STAGING_RELEASE_CHECKLIST.md.
