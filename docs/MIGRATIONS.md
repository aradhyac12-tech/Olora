# Migration sequence and live-state check (current through 0043)

Source of truth: `database/migrations/` (35 forward migrations, numbers 0001–0043 with gaps; every one has a `.down.sql`). Checked against the folder on 2026-12-09. **0043 is the latest.** Any document that says 0039 (or any earlier number) is "the latest" is superseded by this page.

## Rules
- Apply the forward `*.sql` files in numeric order. Back up first. Staging before production.
- **Never run a `.down.sql` against staging or production.** They exist for the local test harness (`npm run test:db`, which refuses non-local databases) and for a rehearsal on a throwaway copy. A rollback on live data deletes data.
- Never edit a deployed migration: corrections ship as a new number (0042 corrects 0040).
- There is no `schema_migrations` table. State is read from the objects each migration creates: run **`database/migration-state.sql`** (read-only, safe in the Supabase SQL editor). Every row must say `t`.

## The recent sequence
| # | What it does | Needs a Supabase-specific step? |
|---|---|---|
| 0038 `university_connect` | Institutions, directory, education/occupation records, verification sessions, evidence, reviews, appeals, access log | **Yes**: `database/supabase/0027_enable_rls_university.sql` after it (RLS on, no grants for `anon`/`authenticated`). 0043 below makes this self-contained and also covers the 0041 table, so 0027 is now redundant but harmless. |
| 0039 `discovery_defaults` | People findable by default behind one privacy switch; legacy accounts handled conservatively (ambiguous = private + one-time notice); adds `users.discovery_notice_pending` | No. Rehearse on a copy of real data first: `docs/DISCOVERY_MIGRATION_0039_REHEARSAL.md`. |
| 0040 `education_hierarchy` | Trigger: campus/faculty/department/programme must form a real chain inside one institution | No |
| 0041 `evidence_single_use_grants` | New table `evidence_download_grants` (hash only, single use, ≤5 min) | **Yes**: the new table needs RLS; applied by 0043 |
| 0042 `education_hierarchy_fix` | Replaces the 0040 function body (a parent set to NULL while a child stayed set skipped validation). Trigger unchanged. **Must be applied after 0040; do not stop at 0040.** | No |
| 0043 `university_tables_rls` | For all 14 university tables (0038 + 0041): `ENABLE ROW LEVEL SECURITY`, no policies, `REVOKE ALL` from `anon`/`authenticated` when those roles exist. The API's owner role is unaffected | **This is the RLS/grant step.** On Supabase it must be executed (it is a normal migration file; run it in the SQL editor or with `psql`). On plain PostgreSQL it is harmless. |

Other RLS files for earlier migrations live in `database/supabase/` (0005 … 0027). They are Supabase-only and were applied by number-matching their migration; run `database/supabase/audit_rls.sql` and expect zero rows.

## Confirming the live state (human, on the real project)
1. Run `database/migration-state.sql`; paste only the result rows (never credentials). All seven rows `t`; the final query (tables without RLS) returns **zero rows on Supabase**. (On a plain local database it lists many tables; that is expected there because the RLS files are Supabase-only.)
2. Run `database/supabase/audit_rls.sql` (zero rows expected) and `database/audit-live-rls.sql`.
3. Record date, person, commit, result in `docs/STAGING_RELEASE_CHECKLIST.md`.

## What was executed (local only, 2026-12-09)
`migration-state.sql` was run on a local PostgreSQL 16 after applying all forward migrations (7/7 `t`), then after rolling back 0043 and 0042 on that disposable database (two rows turned `f`, as intended). Nothing was run against Supabase or any staging/production database.

## 0044 evidence scan lifecycle (Phase 4)
Adds scan columns, `retention_hold`, `evidence_scan_events`, `job_runs`, trigger `wcim_evidence_scan_guard`, the `rekey` access-log action and RLS on the new tables. Has a `.down.sql`. Apply after 0043; **not applied to any real database** (local test DB only). Existing evidence rows are not backfilled as clean: they must be scanned by the worker before reviewers can open them.

## 0045 evidence scan metadata guard (Phase 4.1)
Forward-only replacement of the function `wcim_evidence_scan_guard()` created by 0044 (0044 is NOT edited, it may already be applied). The guard now covers every scanner-owned column (`scan_status`, `scan_attempts`, `scan_next_at`, `scan_lease_until`, `scan_engine`, `scan_engine_version`, `scan_signature`, `scan_error_code`, `scanned_at`): only the worker transaction may change them, a finished scan (clean / rejected) is frozen, attempts move only +1 on claim or to 0 on operator re-queue, leases/signatures/timestamps only where their state allows, and inserts must start clean of metadata. No data is changed and no table is altered, so it is safe to apply with the API running. Apply after 0044; the API logs `db.migration_missing` naming 0045 if it is absent. Has a `.down.sql` (local harness only) that restores the 0044 body.
