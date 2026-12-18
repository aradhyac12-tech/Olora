# Phase 4.1: ClamAV deployment readiness and operator runbook
**Status: the real integration is NOT RUN / BLOCKED.** There is no ClamAV instance in the development environment, so no real malware scan has occurred. The adapter is exercised only at the clamd wire-protocol level against a local socket double (`tests/scanner.test.ts`) and the product state machine with a test scanner. Nothing here simulates a real scan, and evidence is never marked clean without a genuine verdict.

## What the code now guarantees
- **Private network only.** (Corrected in Phase 4.2; the Phase 4.1 text allowed link-local addresses, single-label names and a `CLAMD_ALLOW_PUBLIC_HOST` override, all removed.) Every address `CLAMD_HOST` resolves to must be loopback, RFC 1918 or IPv6 unique-local, checked on every connection and connected to by IP. See `docs/PHASE4_2_SCANNER_PRIVILEGES.md` section 4.
- **Safe startup.** `EVIDENCE_SCANNER` unset or `none` = fail closed (uploads stay quarantined). A bad scanner setting exits with a clear message. Start-up logs `evidence.scanner.health` (ok, engine, version).
- **Limits.** Files are capped at 6 MB (`MAX_EVIDENCE_BYTES`) before storage; each scan has a 30 s timeout (`SCAN_TIMEOUT_MS`, do not raise it to hide a slow scanner); 5 attempts with exponential backoff; 300 s lease so a dead worker's file returns to the queue. clamd must allow at least that size: set `StreamMaxLength 8M` (and `MaxFileSize`/`MaxScanSize` >= 8M).
- **Version recording.** Every clean or rejected file records engine, engine version and time; the database refuses a clean row without them.
- **Observability and alerts.** `GET /v1/university/admin/jobs` shows scanner availability, the quarantine backlog and job freshness. Logs: `scanner.down` (warn, once), **`scanner.outage` (error: alert on this; after 10 minutes down, repeated at most every 30 minutes)**, `scanner.recovered`, plus `job.overdue` for `evidence_scan`.

## Runbook (staging first; nothing below has been run)
1. **Install** clamd on a private host or private service (Render private service / VPC host): `clamav-daemon` + `freshclam` for signature updates. `TCPSocket 3310`, `TCPAddr` the private interface only (never 0.0.0.0), `StreamMaxLength 8M`. No public port, firewall to the API's private address only.
2. **Configure the API:** `EVIDENCE_SCANNER=clamd`, `CLAMD_HOST=<private name>`, `CLAMD_PORT=3310`. Apply migrations 0044 and 0045 first. Restart.
3. **Version check:** log line `evidence.scanner.health` shows `ok:true` and a version string such as `ClamAV 1.x/<db>`. Confirm signatures are current (`freshclam` log, database date in the version).
4. **Clean-file test:** upload a real clean PDF; within ~1 minute `scan_status='clean'`, engine `clamd`, version recorded; the case becomes reviewable.
5. **EICAR test:** upload the standard EICAR test string (as a PDF-shaped test file your security team approves); expect `rejected`, signature name recorded and never downloadable.
6. **Timeout test:** firewall-drop packets (not reject) from the API to clamd; expect `scan_timeout`, retries with backoff, `scan_failed` after 5 attempts.
7. **Outage test:** stop clamd; expect `scanner.down`, then `scanner.outage` after 10 minutes, `job.overdue` for `evidence_scan`, uploads staying quarantined, reviewers seeing nothing.
8. **Recovery:** start clamd; expect `scanner.recovered` and the backlog draining on its own.
9. **Backlog recovery:** quarantined files drain automatically (10 per minute per instance). For `scan_failed`, an administrator calls `POST /v1/university/admin/evidence/:id/requeue-scan` (admin only, audited) after the cause is fixed; attempts reset to 0 (the only legal reset, enforced by the database).
10. **Record** the results with date, clamd version and signature date in `docs/STAGING_RELEASE_CHECKLIST.md`. Until this is done the status stays NOT RUN.
