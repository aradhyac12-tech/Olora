> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# Legacy discoverability policy (migration 0039, revised)

0039 has not been applied to any staging or production database (no such deployment exists), so it was revised instead of adding a patch that could not restore overwritten values.

| Class | Rule | Result |
|---|---|---|
| New account | defaults | discoverable, name-searchable |
| Explicit private (discoverable = false) | keep | private + one-time notice |
| Audit-proven name opt-out | keep intent | private + notice |
| **Ambiguous**: discoverable, name search off, no audit proof | missing audit is never consent | **private + notice** (changed from "findable") |
| Conflicting (private but name on) | private wins | private + notice |
| Suspended / deleted | never exposed | private, no notice |
| Clearly open (both on) | keep | unchanged |

Rehearsal (`bash database/rehearse-0039.sh`, local, 12 fixtures; table in the rehearsal doc): ambiguous fixtures fx_04, fx_08, fx_10, fx_11 now end private with notice; row count unchanged; rollback and re-apply clean. No staging snapshot exists, so **no real account counts are reported**.
Cost of this policy: some people who were findable by ID only become private until they confirm in the notice. That is the privacy-preserving direction; they are not deleted or notified externally.
