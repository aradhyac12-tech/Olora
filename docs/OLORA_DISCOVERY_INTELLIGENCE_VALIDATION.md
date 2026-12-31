> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# OLOra discovery validation: what was checked, what was fixed, what is still not proven

Date: 2026-12-07. Everything here was run **locally** (one machine, one PostgreSQL 16, headless Chrome). **Nothing was run on GitHub Actions, on staging, on a real Android or iOS device, or at 5,000+ accounts.** Where a row says "verified" it means a test in this repository exercised it against real PostgreSQL and passed in the run recorded in section 12. Synthetic tests prove that rules are enforced; they do not prove that recommendations are good for real people.

## 1. Requirements-to-code matrix

Legend: **V** implemented and verified by a test that was run; **T** implemented, thinly tested; **P** partly implemented; **M** missing; **S** a security defect that was found (all listed ones are fixed unless marked open).

| Area | Status | Evidence (file / test) | Notes |
|---|---|---|---|
| Findable by default, one privacy switch | **V** | migration 0039; `discovery.eligibility.integration.test.ts` "findable by default…"; `auth.integration.test.ts` | `users.discoverable` now defaults to true and is the single switch. `findable_by_name` is retired (kept as a column; API field `findableByName` mirrors `discoverable`). The separate "find me by name" toggle was removed from the UI. |
| Legacy accounts keep explicit privacy | **T** | migration 0039 SQL | Not blindly flipped: `discoverable = false` stays false and the person gets a one-time notice (`discovery_notice_pending`, answered with "Make me findable" or "Keep private"). People who had actively turned off name search (an audit row exists) become private. The migration logic itself is **not covered by an automated test** (only by `test:db` applying it on an empty database). |
| One eligibility rule (blocks both ways, suspension, restrictions, deleted) | **V** | `discovery/eligibility.ts`; SQL `wcim_discovery_eligible`; tests "SQL eligibility function agrees with the directory", "blocks in both directions…" | Used by opportunities, finding, directory, name search, university search. The profile, Orb and introduction-suggestion paths were **not re-audited line by line**; they predate this change and use their own checks (see section 11). |
| Restricted middle member (S) | **S → fixed, V** | `VIA_SET`/`VIA_PATH` checked only `account_status` and `accepts_introductions`, not `account_restrictions`. Now `canConnectThrough`. | Test "a middle member who is suspended, or whose introductions are suspended…" with real `account_restrictions` rows for `suspend_introductions`, `suspend_temporary`, `suspend_permanent`. I did not run the new test against the old code to show it failed first. |
| Race: block/restriction applied during a recommendation or introduction | **M** | none | Not tested. The introduction path has database triggers that refuse restricted parties (0011); concurrency was not exercised in this phase. |
| Mutual connections: confirmed only, hidden respected | **T** | existing `trust.growth`, `discovery.viapath` tests; university search now excludes restricted middles | Pending/blocked exclusion existed before. Full viewer × target × middle × state matrix (section 7 of the brief) was **not** built. |
| Friends of friends | **V** (existing) | `discovery.viapath.integration.test.ts` | Ranking by number of independent paths and connector diversity: **not verified**. |
| Contact matching (keyed HMAC tokens, opt-in, deletion) | **T** | `contactMatch.integration.test.ts` (existing, passes) | Adversarial testing requested here (bulk upload, enumeration, rate-limit bypass, revocation, cross-account) was **not extended** this phase. Existing tests cover keyed tokens, key rotation, verified-number-only phone matching, token deletion with the member. |
| Nearby | **T** | `nearby.integration.test.ts` (existing) | Coarse cells, expiry, opt-in, no coordinates leave the server are tested. Repeated-query triangulation resistance is **not** tested. |
| Recommendation feedback | **T** | existing `/v1/discover/feedback`, `/dismiss`, migration 0035 | Ownership and "dismissed people do not return" were not re-verified this phase. Reports/blocks from a card were not traced. |
| Duplicate suppression with several explanations (Scenario H) | **M** (unverified) | none | Not tested. |
| Ranking quality (precision@k, conversion, diversity) | **M** | none | No evaluation harness exists; weights in `discovery/ranking.ts` and `opportunities.ts` are fixed constants and have **not** been tuned or measured. |
| Explanation truthfulness | **T** | existing tests assert reasons exist only with evidence; labels `levelLabel` never call self-declared education verified | No new explanation tests. |
| University: identity binding to editable display name (S) | **S → fixed, V** | `decide()` compares with `identity_checks.verified_name` when a verified identity exists; the basis (`identity_basis`) is stored; confirmation requires `verified_identity` | Test "display name cannot prove identity" and the database CHECK `evidence_confirmed_two_reviewers_proof`. A document can still be **reviewed** on a display-name match (recorded as the weaker basis); it can never be **confirmed**. |
| Institution-confirmed needs real proof, two reviewers | **V** | DB CHECK + `decide()`; test in `university.integration.test.ts` | Needs: verified identity, first reviewer marked reviewed, a *different* second reviewer, issuer, evidence reference, verification source, signature result, written justification, and a method the provider really offers. **Limit:** OLOra cannot itself validate a signature or open an issuer page; the second reviewer attests it. The code only checks that a signature marker exists in the PDF for the `digital_signature` method. |
| `capabilityOf` returned the same result in both branches (S) | **fixed, V** | `university/provider.ts` | Now lists the independent methods a provider genuinely has; `institution_assertion` only if signed assertions are supported, which needs a verifier that does not exist. |
| Seed advertised signed assertions (S) | **fixed, V** | 0038 seed + CHECK in 0039 | `myedu_oshsu.signed_assertion_supported` is false and the database refuses true. `issuer_verifiable` is a new provider flag, false until an operator has actually confirmed the university publishes a verification page. With it false, MyEDU evidence can be **document_reviewed**, and confirmed only via a validated digital signature. |
| `syncAffiliation` overwrote records, hard-coded "student" (S) | **fixed, V** | `university/service.ts`; test "education records are the source of truth…" | Affiliation is a projection recomputed from all the member's records at that institution; relation follows the record (current→student, former/graduate→alumni, other→member); a university-email affiliation is never touched. |
| Directory data (OshSU faculties, departments, programmes) | **M** | seed deliberately has none | No authoritative public source was available here. Not invented. An administrator must enter them (the admin form still takes institution ids; a searchable selector exists only for members). |
| Admin UI: UUID input, searchable selector | **P** | `web/staff.js` | Unchanged. |
| Education/occupation forms (all fields, edit in place) | **P** | existing forms | Edit-in-place and several requested fields (degree, employment status, qualifications, department visibility) are **not** done. |
| Orb on the same graph rules | **T** | existing | Not re-audited. |
| Profile settings flicker; cold-start loading; blank screen on resume | **fixed on code, not device-verified** | `web/app.js`, `boot.js`, `styles.css` | See 8. |
| Performance at 1k–100k accounts | **M** | `tests/bench/discovery.bench.ts` exists from an earlier phase and **was not run** now | No scale claim is made. |
| CI, staging, Android/iOS | **M** | | Not run. |

## 2. Recommendation model (as it actually is)
No new engine was written. The existing code is used: candidates and reasons in `discovery/opportunities.ts`, name/university finding in `discovery/finding.ts`, ordering in `discovery/ranking.ts` (deterministic comparator), feedback in `/v1/discover/feedback`. This phase only moved **eligibility** into one place (`discovery/eligibility.ts`) so that a high relevance can never bring back a blocked, suspended, restricted or private person. Reasons shown are those the existing code derives from stored evidence. The brief's list of services (candidate, evidence, diversity, rotation…) was **not** created as separate classes; creating competing structures around working code was judged riskier than useful.

## 3–5, 9 (ranking evaluation, scenarios A–H, explanations)
**Not done.** No synthetic graph evaluation, precision@k, or tuning was run. Doing it honestly needs a labelled scenario set and (for real quality) user feedback that does not exist yet. These remain open work.

## 6. Contact privacy results
Existing tests pass (listed above). The adversarial checklist (enumeration, bulk upload, rate-limit bypass) was **not** extended in this phase.

## 7. Mutual/graph privacy results
One real defect found and fixed (restricted middle). The full combinatorial matrix was **not** built.

## 8. UI journey results
Fixed from your recordings and not verified on a device: status-bar overlap when scrolling (opaque safe-area cover), blank screen after the app has been away (repaint and reload watchdog), cold-start flicker (early boot script, single coalesced redraw), profile cards that popped in after first paint (staff access remembered on the device as a *display hint only*, never as permission). Browser E2E journeys (28) are listed in section 12. The "Connections → Discover → card → profile → connect" journey with dismiss/block/report was **not** re-driven in a browser this phase.

## 10. Performance
**Not measured.** No claims.

## 11. Security findings
1. Restricted intermediary could bridge people (fixed).
2. University evidence compared a document name with the editable display name (fixed: verified identity required for confirmation).
3. Provider seed advertised unbuilt signed assertions (fixed, database-enforced).
4. `syncAffiliation` could withdraw a university-email affiliation and collapse several records into one (fixed).
5. **Open, not audited:** the older profile card, Orb graph and introduction-suggestion queries still contain their own eligibility conditions; they should be moved onto `eligibility.ts` and covered by the same parity test.
6. **Open:** reviewer-attested proof (signature / issuer page) is a human attestation, not machine verification.
7. **Open (pre-existing):** duplicate-evidence refusal reveals a file was already used.

## 12. Test execution results
All local, 2026-12-07, one machine (PostgreSQL 16 on port 55432, headless Chrome):
- Typecheck: pass.
- Unit tests (`npm test`): 264 pass, 0 fail, 0 skipped.
- Migrations (`npm run test:db`, includes 0039 apply, rollback, re-apply and the RLS file): pass.
- PostgreSQL store tests (`npm run test:pgstore`): **291 pass, 0 fail, 0 skipped** (6 new tests this phase: restricted middle, blocks both ways, SQL-vs-directory eligibility, findable by default, multi-record affiliation, display-name identity binding; the university integration test was extended; four older tests that asserted the retired opt-in name search were rewritten to the new rule).
- TLS tests: 4 pass.
- Action audit (`scripts/audit-actions.mjs`): clean. Production build: ok.
- Browser E2E (`npm run test:e2e`): 28 of 28 journeys pass on the final run. Two test-only changes were needed: the journeys no longer toggle the removed "find me by name" switch, and the keyboard walk now waits for the loading placeholder to disappear (an earlier full run failed once on that race; it passed alone twice).
- Not executed: GitHub Actions, staging, Android/iOS, benchmarks, accessibility audit beyond the existing keyboard/contrast journeys.
- CI minimums were raised to the counts found (unit 264, store tests 291) in `.github/workflows/ci.yml`; CI itself has not run them.

## 13–14. CI and staging
Not run. No GitHub Actions run, no staging deployment, no backup-restore drill.

## 15. Remaining defects / not built
Ranking evaluation and tuning; scenario A–H tests; contact/nearby adversarial tests; full mutual-privacy matrix; move remaining queries to the central eligibility; race tests; OshSU directory data; searchable admin selectors; full education/occupation forms; benchmarks; CI; staging; devices.

## 16. Production blockers
Staging and CI validation; legal/privacy review of evidence handling; the migration's legacy-account rules need a staging rehearsal against a copy of real data; a reviewer process; ranking quality unmeasured.

## 17. Decision
**NO-GO for production. CONDITIONAL GO for a controlled staging run**, because the defaults, eligibility, trust and university defects found by audit are fixed and tested locally, but the validation work this brief asks for (quality evaluation, adversarial tests, scale, CI, staging, devices) has not been done.
