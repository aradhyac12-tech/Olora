# OLOra: Final Authorization Tests, Discovery Load Testing and Staging Verification

Date: 2026-12-06. Every figure below comes from a local run against a throwaway PostgreSQL 16 on the author's machine. **Nothing here was run on staging, and nothing was run on GitHub Actions.**

## 1. Per-connection permission results
`apps/api/tests/pg/connections.permission.integration.test.ts` (6 tests, all pass) exercises `PUT /v1/connections/:id/permission` over real HTTP against Postgres, scenarios A to G:
- Denying one connection blocks introductions through that connection only. Other connections of the same member stay usable.
- A deny by either party sets `relationships.permission_status` to 'denied' (it is the AND of both flags). Re-allowing by only one party does not restore it.
- The permission route does not change the account-level setting, and the account setting does not change connection rows.
- Pending, revoked and blocked connections cannot be made usable through this route.
- Discovery's "via" path and the trusted-graph view stop using a denied connection.

## 2. Account versus relationship behaviour
- Account `accepts_introductions` is checked on the **connector** at creation time. The recipient's own flag does not gate creation; the recipient is gated by discoverability and by their consent step.
- Connection permission is per participant and per relationship. Both must allow. Either party can withdraw alone.
- Discovery honours both: a middle member who is introduction-averse, suspended, blocked, or has a denied or revoked link yields no via path (proved by `discovery.viapath`).

## 3. Concurrency results
A second database client holds `SELECT ... FOR UPDATE` on the relationship while an introduction is created and a deny or revoke is committed. The waiting introduction then sees the committed state and is refused (introductions take FOR SHARE, permission changes take FOR UPDATE). Tested for deny and for revoke. This covers lock ordering on one relationship in one database. It was not tested under multi-instance production load.

## 4. Discovery benchmarks (local, synthetic data)
Browse is the candidate SQL plus rescoring. Latency is end to end through the API on the author's machine, 40 samples for browse and search, 30 for directory.

| Users | Visible | Rows before LIMIT 300 | Rows returned | SQL exec (ms) | Browse p50 / p95 (ms) | Search p50 / p95 (ms) | Directory p50 / p95 (ms) | Buffer hits | Temp written |
|---|---|---|---|---|---|---|---|---|---|
| 100 | 67 | 34 | 34 | 3.7 | 11.5 / 15.3 | 10.1 / 12.6 | 3.7 / 6.6 | 649 | 0 |
| 320 | 236 | 29 | 29 | 5.8 | 12.1 / 18.0 | 7.8 / 9.5 | 3.0 / 6.1 | 1,922 | 0 |
| 1,000 | 737 | 443 | 300 | 26.9 | 31.9 / 47.3 | 15.6 / 19.1 | 2.7 / 4.5 | 9,077 | 0 |
| 5,000 | 3,740 | 2,239 | 300 | 86.8 | 83.4 / 90.2 | 40.8 / 46.1 | 2.5 / 3.3 | 44,892 | 0 |

Process memory (RSS of the Node test process, not the database): 186 to 233 MB, flat across sizes.
Rotation and diversity: across 10 pages, 34, 29, 86 and 93 distinct people were seen at 100, 320, 1,000 and 5,000 users. At most 4 per reason kind on a page for 320 and above; at 100 users the cap yielded to spare-slot filling (9), which is the documented behaviour when there are too few candidates.
Caveat: the data is synthetic, and the numbers come from one machine with a warm cache. Absolute times will differ on production hardware, so use them for scaling behaviour only.

## 5. Query plans and the optimisation
Raw JSON and plan text are in `docs/benchmarks/`.
**Defect found:** the per-row `VIA_PATH` correlated subquery made the browse SQL scale badly. Before the fix, execution was 92.7 ms at 100 users, 179.6 ms at 320 and 941 ms at 1,000, and the 5,000-user run returned HTTP 500 (see `before-fix/NOTE.md`).
**Fix:** `VIA_SET`, a once-computed `MATERIALIZED` CTE of everyone one confirmed hop beyond an active, introduction-accepting, unblocked middle member. `people()` tests membership with `IN (SELECT id FROM via)`. `VIA_PATH` is retained for `finding.ts`. `discovery.viapath` proves VIA_SET equals VIA_PATH across blocks, suspended and averse middles, and denied or revoked links.
**Result:** 26.9 ms at 1,000 users and 86.8 ms at 5,000. Plans use the existing relationship indexes (for example `relationships_source_live_idx`). No index was added, because the plans give no evidence for one. Ranking weights, the 300 candidate limit and the recommendation semantics are unchanged. A tie-break correction (score, then least recently shown, then name) is also in.
Remaining risk: cost still grows roughly linearly with visible users. Beyond a few thousand users, re-measure on production-like hardware.

## 6. GitHub Actions
**Not run.** The workspace is not a git repository and has no valid GitHub token. `.github/workflows/ci.yml` was inspected only. Its pgstore minimum is 275 and the TLS group is a separate job. A source-level inspection is not a passing run. To run it:
```
git init && git add -A && git commit -m "OLOra final"
gh repo create <owner>/olora --private --source . --push
gh run watch
```
Then record the run URL and conclusion here. Until then the status is NOT RUN.

## 7. Full test totals (final source, local)
| Group | Result |
|---|---|
| Typecheck | clean |
| `npm test` (unit) | 259 pass, 0 fail |
| `npm run test:db` (migrations, constraints, rollback, re-apply) | PASSED |
| pgstore integration | 275 pass, 0 fail |
| `npm run test:pgtls` (throwaway server and CA) | 4 pass, 0 fail |
| E2E journeys (headless Chrome) | 27 of 27 PASSED, exit 0 |
| `npm run build` | ok. Warnings: CONTACT_EMAIL and GRIEVANCE_OFFICER_NAME unset |
| Action inventory (`scripts/audit-actions.mjs`) | no missing handler, form or view |

## 8. Staging checklist status
All 15 items are **NOT RUN or BLOCKED** (no staging environment or credentials). Details are in `docs/STAGING_RELEASE_CHECKLIST.md` ("Execution status"). Local evidence is listed there and is labelled as local.

## 9. Accessibility results
Source: `apps/api/tests/e2e/a11y2.e2e.mjs` and `docs/accessibility-measurements.json`, measured at 390x844 across the six areas. These are scripted measurements only.
- No unnamed controls, no images without alt text, one h1 per view, main and nav landmarks present, live regions present, no duplicate IDs, no horizontal overflow, and no overflow at 200% text scale.
- Keyboard: every stop shows a focus ring.
- Touch targets: nothing under 24px. The brand link (80x31) and the Privacy switches are under 44px. These are noted as below the 44px guideline, not fixed, because the brief allows no redesign.
- **No screen reader (VoiceOver, TalkBack, NVDA) was used.** Screen-reader behaviour is unverified. A manual audit is still required.

## 10. Outstanding deployment requirements
1. Staging environment, with all 15 checklist items executed and recorded.
2. A real GitHub Actions run, green.
3. A backup and restore drill on the production database provider.
4. Legal review of the privacy policy, terms and consent copy. Set CONTACT_EMAIL and the grievance officer details.
5. Manual assistive-technology testing.
6. Production TLS with certificate verification against the provider CA, and the production secrets from `docs/env-vars.md`.
7. Re-run the benchmark on production-like hardware.

## 11. Native and push limitations
No native iOS or Android build and no push notification delivery were tested. Both are out of scope here and unverified. The web client is the only surface that was exercised.

## 12. Recommendation
- **Web: CONDITIONAL GO for a staging deployment only.** Production is gated on items 1 to 5 above. OLOra is **not** called production-ready: staging, backup restoration, legal review and assistive-technology testing are unverified.
- **Native and push: NO-GO.** Not built or tested.
