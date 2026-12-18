> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# Migration 0039 rehearsal (discovery defaults)

Run: `bash database/rehearse-0039.sh` (creates and drops scratch database `wcim_rehearsal_0039` on the local test server; fixtures in `database/rehearse-0039.fixtures.sql`).
Executed locally 2026-12-07 against PostgreSQL 16, migrations 0001–0038 applied first, then 0039. **Not run against any staging or production copy.**

| Fixture | Before (discoverable / findable_by_name) | After (discoverable / findable / notice) | Meaning |
|---|---|---|---|
| fx_01 open (earlier audit row, flags now true) | t / t | t / t / no | untouched |
| fx_02 explicit private | f / f | f / f / **notice** | stays private, told once |
| fx_03 proven name opt-out (audit row) | t / f | **f** / f / **notice** | the person's own choice is honoured: becomes private, told |
| fx_04 legacy default name-off, no audit (ambiguous) | t / f | **f** / f / **notice** | revised policy: private until the owner chooses |
| fx_05 private, no username | f / f | f / f / no | not in the SELECT (username NULL); the notice rule needs a username |
| fx_06 suspended, private | f / f | f / f / no | no notice to a suspended account; nothing exposed |
| fx_07 deleted | t / f | t / t / no | row only; deleted accounts are excluded by eligibility |
| fx_08 audit row of another actor | t / f | t / t / no | another person's audit never affects this account |
| fx_09 conflicting (f, t) | f / t | f / t / **notice** | private wins |
| fx_10 audit says name search on | t / f | t / t / no | |
| fx_11 unrelated privacy change | t / f | t / t / no | |
| fx_12 open, no audit history | t / t | t / t / no | |

Row counts before and after: 11 / 11 (no row created or removed). No account that was private became discoverable. Rollback (0039.down) and re-apply both ran cleanly.

Findings and limits
- The opt-out proof is the audit event `trust_privacy_changed` with metadata `findableByName = 'false'`. Accounts whose opt-out was never audited are indistinguishable from a legacy default; they become findable by name (not newly discoverable: they already were).
- This is a rehearsal of fixtures, not of real data. Before staging: run the same SELECTs on a production snapshot and review the count of fx_03-type rows.
- Down migration restores the old column defaults and drops the notice column; it does not restore rows that 0039 changed (fx_03 stays private, which is the safe direction).

Update 2026-12-07: policy revised, see PHASE_2_DISCOVERABILITY_PRIVACY.md. fx_08, fx_10, fx_11 (ambiguous, no proof of consent) now also end private with notice; fx_07 (deleted) ends private without notice. The rows above show the earlier outcome for those fixtures.
