# Phase 4.2: scanner privileges, claims and network restrictions

Status: implemented and tested on a throwaway local PostgreSQL 16 only. **Nothing here has been applied to staging or production.**

## 1. Who may change scan state
Scanner-owned columns on `affiliation_evidence`: `scan_status`, `scan_attempts`, `scan_next_at`, `scan_lease_until`, `scan_engine`, `scan_engine_version`, `scan_signature`, `scan_error_code`, `scanned_at`, `scan_claim`, `scan_reason`.

Migration 0046 makes the trigger `wcim_evidence_scan_guard` require BOTH the transaction flag `olora.scan_worker = '1'` AND that the current database role is a member of `olora_scan_worker`. The flag alone (the Phase 4.1 rule) could be set by anyone who can run SQL as the application, so it is no longer enough.

`olora_scan_worker` is NOLOGIN, NOSUPERUSER, NOBYPASSRLS, has no password and owns nothing. A **login** that is a member of it does the scanning.

### What the worker login may do (column-level grants, RLS policies `wcim_scan_worker*`)
- `affiliation_evidence`: SELECT only the columns it needs (ids, status, ciphertext, iv, tag, key_version, hash, `scan_*`); UPDATE only `scan_*`, `status`, `reason_code`, `assigned_to`, `blob`, `iv`, `auth_tag`. No INSERT, no DELETE.
- `education_records`: SELECT (id, verification_level), UPDATE (verification_level, updated_at). `evidence_download_grants`: SELECT (evidence_id, used_at), UPDATE (used_at). Append only on `evidence_scan_events`, `verification_events`, `trust_audit_events`. `job_runs`: only the `evidence_scan` row.
- Nothing else. The tests iterate every table in `public` and fail if the worker holds any other privilege.

## 2. Claim ownership
`claimNext()` takes one file (`FOR UPDATE SKIP LOCKED`), sets `scanning`, a random `scan_claim`, the attempt number and a lease. `complete()` applies a verdict only if the row is still `scanning` with the same token, the same attempt and an unexpired lease; otherwise it returns `skipped` and changes nothing (`evidence.scan.stale_claim` is logged). `requeueExpired()` clears the token. Leases were not lengthened.

## 3. Deployment: real separation vs compatibility mode
| Mode | How | What you get |
|---|---|---|
| Compatibility (default) | One `DATABASE_URL`. The migrating role is added to `olora_scan_worker`. | Everything works. **No privilege separation**: the app can do what the worker does. Logged as `scan.privilege_separation_off`. |
| Separated | `DATABASE_URL` = non-owner app login that is NOT a member; `SCAN_DATABASE_URL` = worker login. Example: `database/roles/phase4_2_roles.example.sql`. | The app cannot set scan state, even with SQL injection or a bug. Logged `scan.privilege_separation_on`. If the app login IS a member the API logs `scan.app_role_can_impersonate_scanner` (error). |

The worker has its own pool (max 3). It still runs inside the API process, so this is **database-level** separation, not process separation. For process separation, run a second copy of the API (or a small script) with only `SCAN_DATABASE_URL`, the evidence key and the scanner address, and no app secrets; that is not built.

### Residual risks (be honest about these)
- **If the app connects as the table owner** (on Supabase, the `postgres` role), it can disable triggers, change grants and `SET ROLE`; there is no boundary at all. Separation needs a non-owner app login.
- The evidence key is available to whatever process runs the worker.
- Single-role compatibility mode is the default so an upgrade cannot break a working deployment. It is not secure against a compromised app.
- Superusers and the table owner count as scanner members.

## 4. Scanner network restrictions
`CLAMD_HOST` is set by the operator. Per connection, the adapter resolves the name (all A/AAAA records), requires EVERY address to be loopback, RFC 1918 or IPv6 unique-local, and then connects to that IP literal (no second lookup, so DNS cannot change between check and connect). Refused: public addresses, link-local (the metadata range `169.254.169.254`, `fe80::/10`), `fd00:ec2::/32`, CGNAT `100.64.0.0/10` (includes `100.100.100.200`), `192.0.0.192`, multicast, unspecified, NAT64, 6to4, IPv4-compatible addresses, and IPv4-mapped IPv6 forms of any of these. A mixed private+public answer is refused whole. Lookup failure or an empty answer is `scanner_dns_failed`; a refused address is `scanner_address_refused`; both are "scanner unavailable" (the file stays quarantined; nothing is rejected, nothing is cleaned). `CLAMD_ALLOW_PUBLIC_HOST` is removed.

Cost: Tailscale/CGNAT addresses are not accepted. Use a private VPC address.
**Not verified:** real DNS (the sandbox has none); tests inject a resolver. Real ClamAV was not available.

## 5. Rejection reasons
Stored in `scan_reason` (and `reason_code`, which the owner never sees precisely: the owner API says `file_rejected`). `malware_detected` (a scanner named it), `invalid_document_structure`, `active_content_detected`, `unsupported_file_type` (unknown type or encrypted), `file_integrity_failure` (hash mismatch after good decryption), `scanner_rejected` (ClamAV `Heuristics.Limits|Encrypted|Broken`: resources/policy, not malware). `scanner_unavailable` is a class of temporary error and never rejects. Logs carry codes, never file content.

## 6. ClamAV protocol hardening
Reply capped at 1024 bytes (`scanner_reply_too_large`); a reply counts only when it is one NUL-terminated line with nothing after the NUL; `clean` only for exactly `stream: OK`; reset/early close is `scanner_closed`; the 30 s limit is an overall deadline (a slow-drip server cannot extend it); writes honour backpressure; the 6 MB limit is unchanged. Tested against adversarial local TCP servers, which proves the adapter, not ClamAV.
