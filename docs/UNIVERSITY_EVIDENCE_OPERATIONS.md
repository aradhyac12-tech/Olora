> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# University evidence operations — status and design

Honest status as of 2026-12-07. "Implemented" means code plus a test that was actually run locally on PostgreSQL. Nothing here has run on staging.

| Area | Status |
|---|---|
| Single-use download grants | **Implemented** (migration 0041, `evidence_download_grants`). 256-bit random token, only its SHA-256 stored, 120 s lifetime, bound to evidence + reviewer, consumed by one atomic `UPDATE … WHERE used_at IS NULL`. Tested: replay refused; 8 concurrent downloads on one grant → exactly 1 success; failed attempts are not logged as downloads. |
| Encryption at rest | Implemented earlier: AES-256-GCM, AAD = user:evidence id, 6 MiB cap, magic-byte sniffing. |
| Retention / expiry sweep | Code exists (`scripts/university-sweep.mjs` → `UniversityService.sweep()`): expires overdue verifications, destroys evidence past retention, counts reviews stuck 7+ days. **No scheduler is configured by this repo, no last-success record, no overdue alert.** Needs an operator-owned cron/Cloud Scheduler plus an alert on "no successful run in 36 h". BLOCKED on infrastructure; not marked complete. |
| Quarantine / malware scan | **Not implemented.** No scanner exists locally. Evidence is inspected structurally (type by content, active-content flags) but is never labelled "scanned" or "clean". A scanner integration must add a `scan_status` (`unscanned` default, never auto-promoted) and block reviewer download until `clean`. |
| Key rotation | **Not implemented; design only.** Add `key_id` to each sealed blob (stored beside iv/tag), keep a keyring `{id → key}` in secrets (current + previous), decrypt by `key_id`, re-encrypt in a batch job (read → open with old key → seal with new key → single UPDATE guarded by the old `key_id`), audit each row, retire the old key only when no row references it. |
| Deletion verification | Existing tests assert content is destroyed and status stops showing as verified after withdrawal/deletion/expiry. No automated post-sweep verification job exists. |

Operator checklist before staging: schedule the sweep, alert on its absence, decide the scanner, provision a second evidence key before rotation work. Use synthetic evidence only.

## Schema and RLS (2026-12-09)
Evidence tables come from 0038 and 0041 (`evidence_download_grants`: single-use, hashed, at most 5 minutes). Migration **0043** enables row level security with no policies and revokes `anon`/`authenticated` on all 14 university tables; on Supabase it must be executed (`docs/MIGRATIONS.md`). Confirm with `database/migration-state.sql`. The sweep job and key rotation remain as described above.
