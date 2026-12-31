> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# Migration 0040 bypass — fixed by 0042

Bug (0040): the trigger returned early on UPDATE when every structural column was either unchanged **or set to NULL**. Setting `faculty_id = NULL` while `department_id`/`programme_id` stayed populated therefore skipped validation and produced an orphaned child.

Fix (new migration `0042_education_hierarchy_fix`, replaces only the function body; 0040 untouched, down restores the 0040 body):
- any change (`IS DISTINCT FROM`) to institution, campus, faculty, department or programme validates the WHOLE resulting record;
- updates touching no structural column (e.g. field of study, years) skip validation, so legacy incomplete records stay editable;
- referential `ON DELETE SET NULL` runs at `pg_trigger_depth() > 1` and is never blocked.

Tests (`university.hierarchy.integration.test.ts`, real PostgreSQL, 4/4 pass locally 2026-12-07): faculty cleared with children set; department cleared with its programme set; faculty changed under unchanged department; department changed under unchanged programme; incompatible campus; institution changed; consistent clearing and valid move accepted; directory delete nulls references; three concurrent structural UPDATEs always leave a valid chain; direct SQL insert/update; legacy incomplete row editable.
Not verified: I did not re-run the new assertions against the old 0040 function to show they fail there. Concurrent *directory* changes (a faculty re-parented while a record is saved) are not covered.
