# University evidence at $0: what was built, what was not (2026-12-15)

**This is secure document handling and validation. It is not antivirus protection.** A file that passes validation can still be harmful. OLOra never opens, renders or executes uploaded documents, and never tells a member their file was "virus scanned" unless a real antivirus engine did it.

## 1. Audit (from source)
- Upload, encryption, quarantine, scanning, reviewer grants and decisions already exist in the **Render API** (`apps/api/src/university/{service,evidence,scanWorker,scanner,jobs}.ts`), with Supabase Postgres as the store. Documents are sealed with AES-256-GCM (key ring, AAD-bound) and kept in `affiliation_evidence.blob`, **not** in Supabase Storage. No Edge Functions or Storage buckets are used by the project.
- Existing, preserved: 6 MB limit (stricter than the 10 MB suggested), real-signature sniffing (PDF/JPEG/PNG), SHA-256, empty/corrupt/active-content/encrypted refusal, single-use 120 s download grants, per-reviewer assignment, two-reviewer confirmation, append-only audit events, retention jobs, RLS.
- State names: the database keeps `scan_status` quarantined / scanning / clean / rejected / scan_failed. The requested names map as: upload_pending+stored = quarantined; validation_pending = scanning; validation_passed / awaiting_security_review = `clean` (**internal name only; with engine `olora-validator` it means "passed validation and was released for human review"**); validation_failed = rejected or scan_failed; pending_human_review = evidence status `document_review_pending`; approved/rejected = evidence decision; quarantined unchanged. No columns or tables were added and no migration was needed.

## 2. What changed
- `ValidatorScanner` (engine `olora-validator`), selected with `EVIDENCE_SCANNER=validate`: re-checks real file signature, size (min and max), PDF structure, encryption, active content (JavaScript, launch/open actions, forms, rich media, also when hidden with `#xx` escapes) and **embedded files**. It never returns "malware-free".
- `isAntivirusEngine()`; members see words from `documentCheck()`: "Validating document" → "Document validation completed" / "Document could not be validated" / "Document rejected" (with a plain reason). "Document checked" appears only for a real antivirus engine (`clamd`).
- Trust Center (Education): a progress line "Document submitted → Document validated → Awaiting review → Decision". Uploading never verifies anything.
- `render.yaml`: `EVIDENCE_SCANNER=validate` (the paid ClamAV service proposed earlier was removed), generated `EVIDENCE_ENCRYPTION_KEY`.

## 3. Requirement status
| Item | Status |
|---|---|
| $0, no new hosting, no scanning API | PASS (runs in the existing Render API) |
| Private Storage bucket, Edge Functions (upload, validate, access, review), Storage RLS, resumable uploads | NOT BUILT. The documents live encrypted in Postgres behind the API, which already gives private-only, server-authorized, short-lived, single-use access. Moving to Storage would mean moving the encryption key into Edge secrets and rewriting upload and review; there is no Deno, Supabase CLI or Supabase project reachable here to run or test Edge Functions, so building them untested was rejected |
| Validation: signature, size, empty, corrupt, unsupported, active content, embedded files, encrypted | PASS (7 unit tests) |
| Not trusting client filenames or MIME | PASS (content is sniffed; no filename is stored or used) |
| Authorization, IDOR, reviewer limits, owner cannot decide | PASS (existing suites + new PostgreSQL test) |
| Honest wording, no "clean/virus/malware-free" to members | PASS (unit + PostgreSQL test) |
| Direct PDF rendering / sanitized previews | NOT BUILT on purpose: reviewers get attachment downloads only |
| Cron cleanup of abandoned uploads / retention | EXISTING (app jobs, `jobs.ts`); `pg_cron` not used |
| Supabase local stack tests | NOT RUN (no Supabase CLI here); tests use real PostgreSQL 16 |
| Production ready | NO |

## 4. Commands run
`npm run typecheck`; `npm test`; `bash database/run-pgstore-tests.sh`; `E2E_ONLY=university|trust|a11y npm run test:e2e`. Results are in the final message.

## 5. Protects against / does not
Protects: accidental or hostile wrong-type files, empty/truncated files, PDFs with scripts, launch actions, forms or attachments (as detectable by byte patterns), reading anyone else's document, a member approving their own document, and public exposure of originals. Does **not** protect against: malware that has a valid structure (compressed object streams hide content from byte patterns), image exploits against a reviewer's viewer, or a malicious file that a reviewer opens outside OLOra. Mitigation: reviewers receive attachments only, with `nosniff` and no-store headers; open them with a up-to-date viewer in a sandbox. If you ever get a free, genuinely scanning engine you control, `EVIDENCE_SCANNER=clamd` is already supported.

## 6. Deployment
Upload `render.yaml`; no migration; Render generates the key. Keep the key safe (back it up outside Render); losing it makes stored evidence unreadable.

## Evidence progression, state consistency and tests (2026-12-15)

Document validation is **not** antivirus scanning. It checks type, structure and active content. It does not look for malware signatures, and no screen says it does.

### Actual state machine (read from the code, not assumed)
Two stored columns on `affiliation_evidence`:
- `scan_status`: `quarantined` → `scanning` → `clean` | `rejected` | `scan_failed` (admin re-queue is the only way back from `scan_failed`). Finished scans are frozen by database triggers; only the scan worker role writes them.
- `status` (review): `document_review_pending` → `document_reviewed` → `institution_confirmed` (needs a second reviewer plus independent proof, enforced by a CHECK). Also `rejected`, `revoked`, `expired`, `withdrawn`. Reviewers see evidence only when `scan_status = 'clean'`.

### Member-facing progression (one server function, `evidenceProgress`)
The server returns `progress` with four steps and a summary; the browser renders it and derives nothing.

| Stored state | Submitted | Validation | Review | Decision |
|---|---|---|---|---|
| quarantined / scanning | done | **Validating document** (active) | – | – |
| clean + review pending | done | Document validation completed | **Awaiting review** (active) | – |
| clean + reviewed / confirmed | done | done | done | **Decision completed** |
| clean + rejected / revoked | done | done | done | **failed** (Decision: rejected) |
| scan rejected | done | **failed** (Document rejected, plain reason) | – | – |
| scan_failed | done | **failed** (could not be validated) | – | – |
| withdrawn | not shown | | | |

Each step has a text marker (✓ ● ○ ✕) and screen-reader text, so state never relies on colour. There is no percentage and no time estimate. "Validation completed" always carries "this does not confirm your university affiliation". Approval is worded as "not confirmation by the university" unless the status is `institution_confirmed`.

### Consistency and recovery
- One source: `GET /v1/university/me` → `evidence[].progress`. Nothing is derived from browser-only flags.
- While a document is validating, the Education screen asks the server again after 5 s, 10 s, 20 s, then every 30 s, and stops when nothing is in progress. The earlier data stays on screen if a request fails.
- The progression survives a reload (covered by the browser journey).
- Upload: format and size are shown before choosing; empty, oversized and wrong-type files are refused in the browser, and the server re-checks the real content. A refused file creates no stage and no success message, and the typed name stays. Only a server answer says "Document received".
- Recovery: a failed validation is retried by withdrawing the document and sending a different file. Nothing is resubmitted automatically. Duplicate content is refused by a unique index.

### Reviewer progression
Unchanged and re-tested: queue shows only validated evidence; grants are hashed, short-lived, single-use and bound to the reviewer; concurrent decisions produce one winner and one review record; confirmation needs two reviewers.

### Tests added
- `apps/api/tests/evidence.progress.unit.test.ts` (15): every stored state → stage, no antivirus wording, retry rules.
- `apps/api/tests/pg/university.progress.integration.test.ts` (4): full progression through the real worker; failed validation never reaches review and has no download or decision route; the member cannot change states (no route; database unchanged); concurrent conflicting decisions give exactly one winner; expired grant refused.
- `university.e2e.mjs`: refused file keeps the form and the name with no false success; progression order, one active step, reload persistence, decision completed.
- Existing, re-run: scanner claim/lease/role tests, grant single-use under 8 concurrent requests, the trust and accessibility journeys.

### Deployment
No migration and no new setting. `EVIDENCE_SCANNER=validate`, `EVIDENCE_ENCRYPTION_KEY` as before.
