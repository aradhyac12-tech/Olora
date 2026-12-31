# University Connect: production verification (2026-12-15)

Status key: PASS = executed here and passed. NOT RUN = could not be executed from this workspace. BLOCKED = needs something only the owner has.
Nothing here is formal ASVS certification, and nothing was deployed or changed on staging or production.

## 1. Production configuration audit
| Item | Result | Evidence / note |
|---|---|---|
| `EVIDENCE_SCANNER=validate` | PASS (config) | `render.yaml`; invalid values stop the API with "must be none, validate or clamd" (unit test). Validation is not antivirus. |
| `EVIDENCE_ENCRYPTION_KEY` present | PASS (config) / NOT RUN on Render | `generateValue: true` in `render.yaml`. I did not read or print the live value. |
| Key persistence across deploys | PARTIAL | Render keeps a generated value across ordinary deploys. It is **not** backed up by Render for you: deleting or re-creating the service, or a Blueprint re-sync that re-generates it, makes stored evidence unreadable. |
| Key backup / recovery | BLOCKED (owner) | Procedure in section 5. The owner must store a copy outside Render. |
| Missing or wrong key | PASS | Upload refused, nothing stored (`university.keys`); a wrong key clears nothing and leaks nothing; rotation tests cover an unavailable old key. |
| Migration order | PASS | 0001 to 0047 applied in order by `run-pgstore-tests.sh`, `run-db-tests.sh`, `run-e2e.sh`. New: 0047. The API start-up check still asks for 0044 to 0046 only. 0047 is hardening and not required to boot. |
| Seed idempotency | PASS | Regional universities seed (existing test) and MyEDU seed (new test) both applied twice. |
| MyEDU provider | PASS (code, local DB) | `myedu_oshsu`, `user_authorized_portal_evidence`, no auth/API integration, no scraping, no credentials. Portal address changes only after `myedu_portal_url.sql` is run. |
| Institutions / reviewers | NOT RUN | Need the real database. `scripts/grant-role.mjs grant <email> verification_reviewer` per reviewer; at least two for confirmation. |
| `IDENTITY_MANUAL_REVIEW` | PASS (default) | Left `false` in `render.yaml` on purpose; turn on only once reviewers exist. |

## 2. Database role verification
- Test role: `olora_app_test_login`: LOGIN, not superuser, owns no tables, BYPASSRLS (like Supabase `postgres`), ALL on application tables, **not** a member of `olora_scan_worker`. The scan worker uses a separate login in that role.
- `university.approle.integration.test.ts` runs the whole API on that login, then attacks it in SQL. PASS (7 tests): cannot mark a file clean, set review outcomes on unscanned files, set `institution_confirmed`, take the scan role, or mint a verified affiliation; cannot update or delete `verification_reviews`, `evidence_access_log` or `evidence_scan_events`; cannot delete recent `verification_events`; grants are single-use, bound to the reviewer and expire; strangers and owners are refused on every review route. Legitimate flow (upload, scan, review, download, decision) works on that login.
- **Not verified:** the role your production `DATABASE_URL` actually uses. On Supabase that is usually the owner-level `postgres` user. Check it with `select current_user, rolsuper from pg_roles where rolname = current_user` on staging. If it owns the tables, the table owner can disable triggers, so the guards protect against application bugs and a compromised app path, not against someone holding that credential. A separate non-owner login for the API is the stronger setup and is a remaining blocker (section 9).
- "Access another user's evidence" is enforced in the application layer (one app role, no row-level policy for it). It is tested through the API above.

## 3. Reviewer browser results (`reviewer.e2e.mjs`, executed, PASS)
Covered: sign-in and queue; correct validation line and affiliation type on the case; institution shown; authorised download works once, replay refused, other reviewer refused, expired grant refused; non-reviewer refused on queue, case, grant and decision and has no staff entry; student cannot decide or change their own stage; approval shows to the member and survives reopening; a decided case cannot be decided again; rejection reason is shown to the member; two reviewers deciding at once give one outcome.
**Defect found and fixed:** the case screen showed neither the validation state nor the affiliation type. Both are now one line (`#uniFacts`), with no antivirus wording.
Not covered in a browser: "reviewer cannot open evidence that failed validation". The test environment has no way to make a file fail validation after intake, so this is proven at the API/database level (`university.progress`, `university.validate`).

## 4. Persistence and recovery (executed, PASS)
Closed during validation and reopened; reopened after approval; network failure on the status request shows no invented stage and the true one after reload; session expiry during document access drops the dead session; withdrawal then new submission; duplicate of a live file creates nothing and keeps the form; concurrent reviewers.
Not run in a browser: failed validation then withdrawal (cannot induce a post-intake failure; the API path is tested), and "reopened after rejection" is covered by the rejection check but only when the race goes to the rejecting reviewer.

## 5. Encryption recovery
- At rest (PASS): AES-256-GCM, 12-byte nonce, 16-byte tag; the stored bytes contain neither the document text nor even the `%PDF` header.
- Wrong key (PASS): authentication fails; a file bound to another record id also fails; one changed byte fails. The worker clears nothing and the file never reaches review.
- Missing key (PASS): evidence upload is switched off and nothing is stored in clear. Key values are not echoed in configuration errors.
- Backup procedure: after Render creates the value, copy it from the service's Environment page into your password manager, then keep a second copy offline. Never put it in the repository, chat or logs.
- Restore: set `EVIDENCE_ENCRYPTION_KEY` to the saved value (or, if you rotated, `EVIDENCE_ENCRYPTION_KEYS="2:<new>,1:<old>"` with every version still in use), redeploy, then check on **staging first** that a reviewer can open an existing case. A lost key cannot be recovered: the documents are gone, members must resubmit.
- Not demonstrated: an isolated staging restore (no staging access). The decrypt-with-restored-key path is exercised by the rotation and keys tests.

## 6. ASVS-aligned findings
| # | Finding | Severity | Component | Reproduction | Fix | Verification |
|---|---|---|---|---|---|---|
| 1 | Scan history (`evidence_scan_events`) could be edited or deleted by the application login | Medium | Database | `UPDATE/DELETE` as the app login succeeded | Migration 0047: append-only triggers (cascade deletes still allowed) | `university.approle` audit test |
| 2 | Recent `verification_events`, `trust_audit_events` and `moderation_actions` rows could be deleted by the app login | Medium | Database | `DELETE FROM verification_events` succeeded | Migration 0047: rows younger than one year cannot be deleted; retention (730 days or more) still works | `university.approle`, `university.keys` retention test |
| 3 | Reviewer could not see validation state or affiliation type | Low (usability) | Staff UI | Open a case | One-line facts in the case | `reviewer.e2e` |
| 4 | Success message said "Sent. A reviewer will look at it." before validation | Low | Member UI | Upload | Now "Document received. It is being validated." | `university.e2e` |
| 5 | The live production database login is unverified and may own the tables | High until checked | Deployment | See section 2 | Owner check and a non-owner API login | NOT RUN |
| 6 | Encryption key lives only in Render until the owner backs it up | High until done | Secrets | See section 1 | Backup procedure | Owner step |

No other defects were found in: authentication on review routes, object-level access, upload type and size, grant replay and race, CSRF (bearer header by default; cookie mode has its own journey), rate limits (12 uploads, 60 grants, 120 decisions per hour per user), error bodies (no internals), and audit logging of views, downloads and decisions. Not assessed: infrastructure and TLS configuration on Render, dependency vulnerability scanning, and denial of service at scale.

## 7. MyEDU end to end
PASS locally: Osh State University record, provider, portal address (after the seed), user instructions, upload, validation, human review, decision, and final label "Document reviewed by OLOra". It is **not** university confirmation: that needs `institution_confirmed` (a second reviewer plus independent proof), and the app says so. There is no MyEDU API integration, and none is claimed.

## 8. Staging deployment
**NOT RUN.** This workspace has no staging environment and I did not touch production. Inspect migration history first (`select * from schema_migrations` or your tracker), apply 0044 to 0047 only where missing, run both seeds, set the environment, then repeat the journeys in section 3 against staging.

## 9. Remaining blockers
1. Staging deployment and the checks in section 8.
2. Confirm which database login production uses; move the API to a non-owner login with the scan worker on its own login.
3. Back up the encryption key outside Render and rehearse the restore on staging.
4. Apply migration 0047 on staging, then production.
5. Run `myedu_portal_url.sql` on staging, then production.
6. At least two trained reviewers; leave `IDENTITY_MANUAL_REVIEW` off until then.
7. Real antivirus scanning is not provided; the product must keep saying "validated", not "scanned".

## 10. Recommendation
**NO-GO for production today.** GO for staging. Production becomes reasonable once blockers 1 to 5 are done and the staging journeys pass.

## 11. Final regression (executed 2026-12-15)
| Check | Result |
|---|---|
| Typecheck | PASS |
| Web build | PASS |
| Unit tests | 354 / 354 (baseline 349: +5 encryption tests) |
| PostgreSQL tests | 405 / 405 (baseline 393: +7 restricted-login, +5 key/seed/audit) |
| Browser journeys | 34 / 34 pass: profilegate, thread, load, explore, university and the new reviewer journey in one run; the other 28 in a second run (the first full run stopped at my reviewer journey, which had a test bug that I fixed) |
| Accessibility journeys (a11y, a11y2, polish) | PASS, inside the 34 |
No test was deleted, skipped or weakened. CI minimum raised to 405.
