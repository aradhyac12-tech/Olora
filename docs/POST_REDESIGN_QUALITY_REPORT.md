# Post-redesign quality report

> Superseded for current totals and CI status by `docs/FINAL_RELEASE_READINESS_REPORT.md`. The totals in section 9 are from the earlier run (pgstore 256); the current pgstore group has 267 tests. This report's local runs did not include GitHub Actions, and at that time the CI workflow's TLS step was defective (it looked for TLS tests in the pgstore log); that is fixed in the final report.

Scope: quality gate on the redesigned web client (four tabs, graphite design system, Living Thread, Orb). No backend API, consent-model or threshold changes. No new dependencies. Everything below was run on the final source in a local Linux workspace with system Chrome.

## 1. Findings
- The 4 "skipped" Postgres tests were TLS tests that need a TLS Postgres. They are now deterministic via a throwaway server (`database/run-pgtls-tests.sh`, port 55433, two CAs); external-service needs stay separate. Exit 3 means NOT RUN, never a silent skip.
- The notification journey failed because it depended on the real browser permission. It now injects permission state (granted, denied, default, unsupported).
- All 25 browser journeys were rerun, not only the failed ones.
- Test assertions changed only where the product text or structure legitimately changed (tab names, "Passed on", Trust Center sections). No threshold lowered, no test skipped.
- Real defects found and fixed: Orb selection survived a mode switch; the Orb list collapsed on mode switch; missing retry on directory/profile load errors; Help text and error text pointed to removed navigation; header and folds misaligned at >=900px; Orb mode buttons wrapped; segmented chips overflowed at 1280; a type error in my new PG test (caught by typecheck).

## 2. Files changed (main)
web/app.js, web/orb.js, web/trust.js, web/network.js, web/update.js, web/styles.css; scripts/audit-actions.mjs; database/run-pgtls-tests.sh (new), database/run-pgstore-tests.sh; package.json (`test:pgtls`, included in `test:all`); tests: tests/pg/trust.evidence.integration.test.ts (new), e2e quality/a11y (new), shots, notif and others updated; docs (design-system, identity-and-trust, redesign doc, HANDOFF, this report).

## 3. Discovery improvements
Search error state with a retry and hint; directory and profile retry; search results and person preview states covered in screenshots. No ranking, AI scoring or composite score was added.

## 4. Orb improvements
Modes (all / recently connected / timeline) with a 30-day note; selection resets on mode change; list parity with the orb (a `<details>` list that stays open across modes); keyboard and accessible names; reduced motion; pause control. Performance and haptics were not measured on devices (see section 10).

## 5. Trust Center improvements
Per signal: what it shows, what it does not prove, visibility, and real dates where the data holds them (affiliation verified/expiry/revoked). Community has no stored date and says "Date: not recorded". Nothing is fabricated. A PG integration test checks that privacy switches, revocation, expiry and a suspended institution remove evidence from a profile and that strangers see only contact and identity evidence.

## 6. Introduction lifecycle
Covered by the quality journey: new, waiting connector, waiting recipient, accepted, declined, expired, cancelled, completed; duplicate submission prevented; outcome text per state, no false success messages. An accepted introduction does not create a connection.

## 7. Accessibility
Automated plus scripted checks (a11y journey): names, roles, focus, keyboard, 200% text, reduced motion. **No screen-reader (VoiceOver/TalkBack/NVDA) testing was done.**

## 8. Screenshot review
300 screenshots (25 states x 6 widths 320/360/390/430/768/1280 x light/dark) in docs/screenshots/after, reviewed via contact sheets, with the fixes above re-captured and spot-checked (1280 Connections, 320 Orb). Not every one of the 300 was inspected at full size. No before/after comparison is claimed: no original screenshots were captured.

## 9. Test totals (final source)
| Check | Result |
|---|---|
| typecheck | pass |
| unit (npm test) | 259 pass, 0 fail, 0 skipped |
| test:db | passed (migrations, constraints, rollback, re-apply) |
| test:pgstore | 256 pass, 0 fail, 0 skipped |
| test:pgtls | 4 pass, 0 skipped |
| browser E2E, all 25 journeys | all passed (exit 0) |
| shots journey | passed (300 screenshots) |
| build | ok (warnings: CONTACT_EMAIL and GRIEVANCE_OFFICER_NAME not set) |
| action inventory | no missing handlers/forms/views |
Skipped tests: none. Run once each; not repeated for flakiness. One sign-up timeout appeared once right after restarting Postgres and did not recur.

## 10. Remaining limitations
- No Android, iOS, push or real-device validation; no screen-reader testing.
- Orb performance/haptics not measured on real hardware.
- Community signal has no stored date (shown honestly).
- Legal contact env vars unset in this build.

## 11. Release recommendation
Web client is ready for a staged web release; hold native/push and accessibility claims until device and screen-reader testing is done.
