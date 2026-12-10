> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# OLORA — Phase Next final report (discovery privacy parity, university data integrity, evidence operations)

Date: 2026-12-07. All results are from LOCAL runs (PostgreSQL 16 on localhost:55432). **CI has not run. Staging has not been deployed. No real device or real university evidence was involved.**

## A. What was verified (executed locally)
- typecheck clean; unit 264/264; migrations test (db) passes; **pgstore 296/296** on real PostgreSQL; web build ok. Browser e2e: passed locally (section H).
## B. Fixed in this phase
1. **Mutual parity (Phase 1).** MUTUALS and MUTUALS_BATCH now apply the same central eligibility as every other discovery query (restricted/suspended/no-introductions middles, blocks in both directions). Test: 6 PostgreSQL tests incl. a matrix of named vs counted mutuals. Verified the fix is real: with the old conditions two tests fail, with the fix they pass. A *concurrent restriction during a request* test was NOT written.
2. **Education hierarchy (Phase 2).** Application validation rewritten and a database trigger (migration 0040) enforces Institution→Campus→Faculty→Department→Programme, incl. inactive entries, cross-institution, department/programme mismatch, direct SQL insert and update. Legacy incomplete rows stay editable and removable. Edit-in-place (`PUT /v1/university/education/:id`): years/degree can change any time; changing *where* is refused (409) while evidence is pending/reviewed/confirmed so verification history is preserved; duplicates refused. 3 tests, passing.
3. **0039 rehearsal (Phase 3).** 12 legacy fixtures, before/after table, rollback and re-apply: docs/DISCOVERY_MIGRATION_0039_REHEARSAL.md. Fixtures only; not a production snapshot.
4. **Single-use download grants (Phase 5, partial).** Migration 0041; replay refused; 8 concurrent downloads → exactly 1 success.
5. DB test harness fixed to include 0040/0041; CI pgstore minimum 291→296.
## C. Not done in this phase (do not treat as complete)
Phase 4 persistence of reviewer fingerprint/limitations beyond the existing proof columns; Phase 5 scheduler/last-success/overdue monitoring (blocked on infrastructure), quarantine/scan status, key rotation, deletion-verification job (designs in docs/UNIVERSITY_EVIDENCE_OPERATIONS.md); Phase 6 synthetic dataset + precision@k evaluation doc; Phase 7 extra contact/nearby adversarial tests; Phase 8 searchable admin selectors/provenance UI; Phase 9 profile occupation editing UI and any UI for education edit (API only); Phase 10 UI journey validation of the new pieces; Phase 11 new benchmarks at 1k–100k (none run, no scale claims made); Phase 13 CI/staging checklist revision beyond the count bump.
## D. Privacy/trust rules
No change weakens auth, privacy choices or consent; no new packages; no MyEDU credential collection; no claim of official OshSU integration; no invented OshSU data.
## E. Risks
Opt-out of name search that was never audited becomes findable by name after 0039. Reviewer attests issuer verification; OLOra cannot validate signatures itself. Evidence retention sweep has no scheduler or alerting. No malware scanning.
## F. Residual blockers
CI run, staging deploy, real-device testing, scheduler/alerting, scanner, key rotation.
## G. Requirements still to prove on staging
Run 0039/0040/0041 on a production-shaped snapshot; sweep schedule and alert; evidence retention with synthetic files only.
## H. e2e
Browser e2e (all journeys in run-e2e.sh) completed with exit code 0 locally, using the sandbox Chromium via E2E_CHROMIUM_PATH. Not run on a real device.
## I. Verdict
**NO-GO**

Reason: CI has not run, staging has not been deployed, and the evidence-operations items in section C (scheduler/alerting, scan quarantine, key rotation) plus the evaluation and UI phases are not done. Local results justify moving to staging preparation, not public production.
