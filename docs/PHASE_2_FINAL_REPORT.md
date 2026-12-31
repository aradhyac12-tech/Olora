> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# OLORA Phase 2 — final report (partial)

Date 2026-12-07. Local PostgreSQL 16 only. CI not run. Staging not deployed. No real devices, scanner, or student evidence.

## 1. Implemented
- **0040 bypass fixed** (migration 0042, tests; docs/PHASE_2_MIGRATION_0040_FIX.md).
- **Ambiguous legacy discoverability → private + notice** (0039 revised because it was never deployed; docs/PHASE_2_DISCOVERABILITY_PRIVACY.md; rehearsal re-run).
- From the previous phase and still valid: central mutual eligibility, hierarchy trigger and edit-in-place API, single-use evidence grants (migration 0041).
## 2. NOT implemented in this phase (honest list)
Phase 3 full eligibility inventory, cache invalidation tests, concurrent block-during-request tests; Phase 4 scheduler, quarantine/scan lifecycle, key rotation, deletion verification (design in docs/UNIVERSITY_EVIDENCE_OPERATIONS.md); Phase 5 full synthetic graph and recommender metrics (only a pure-ranker test exists); Phase 6 added adversarial tests; Phase 7 admin selectors; Phase 8 profile editing UI and occupation fields; Phase 9 journeys for new pieces; Phase 10 benchmarks; Phase 11 CI job split and staging. Baseline doc (Phase 0) not written separately.
## 3. Database
0041 (grants table), 0042 (function replacement). Down scripts exist for both; 0039 edited before any deployment.
## 6. Tests actually run this session
- `npm run typecheck`: clean. `npm test`: 265/265. `npm run test:db`: ran, no failure reported. `npm run test:pgstore`: 297/297, 0 skipped. All local.
- Browser e2e was NOT re-run after 0042/0039 changes (last pass was before them). Build not re-run.
- Environment note: the sandbox Postgres cluster had to be restarted and the test role/database recreated.
## 8. Unresolved findings
High: no evidence scheduler, no malware quarantine, no key rotation (src/university, scripts/university-sweep.mjs) → blocks accepting real documents. High: eligibility parity across all surfaces and caches unproven (apps/api/src/discovery/*). Medium: recommendation quality unmeasured. Medium: admin directory UI and profile editing incomplete. Medium: CI never executed.
## 9. External blockers
CI runner, staging host, scanner service, scheduler, key store, device testing, authoritative OshSU directory sources.
## 10. Release decision
**NO-GO**
