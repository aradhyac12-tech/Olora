# Test report: OLOra Bridge (2027-01-01)

Where: a cloud container, Node 22.24, PostgreSQL 16, Chromium. Package installs were off, so fastify, @fastify/rate-limit, pg, @simplewebauthn/server, libphonenumber-js, jpeg-js and onnxruntime-web were local stand-ins (not in the project). "Original" = the uploaded zip run in the same container.

| Check | Original | With Bridge | Status |
|---|---|---|---|
| `bridge.integration.test.ts` (15 tests, real PostgreSQL) | n/a | 15/15 | PASS |
| All PG tests | 410: 331 pass, 77 fail, 2 cancelled | 426: 347 pass, 77 fail, 2 cancelled | PARTIAL: same failing names, none new |
| Unit tests | 338: 303 pass, 35 fail | 338: 303 pass, 35 fail | PARTIAL: same failing names, none new |
| `test:db` (apply, constraints, rollback incl. 0066, re-apply) | passed | passed | PASS |
| Typecheck | 83 lines of errors from the missing packages | no new ones | PARTIAL |
| Browser journeys nav, notices, notif, a11y, directory, simple, orb, update, xss | pass | pass | PASS |
| Browser journeys relationships, contacts, trust, admin | fail | fail at the same step | BLOCKED by stand-ins |
| Other browser journeys | not run | not run | NOT TESTED |
| Temporary browser walkthrough of the new screens (inbox, chat, plan accept, failed send and retry = one copy, menu, introduction hand-off, dark, 320 px) | n/a | worked; not kept as a journey in the project | PASS (one-off) |

The unit and PG counts differ from HANDOFF's 354/412 of 2026-12-27 because of the stand-ins.

## Mutation check (RULES.md 4)
With `lockPairsShared` removed from `BridgeService.lockPair`, "a message cannot slip past a block that is being written" FAILED. Restored; passes.

## Not run
`test:pgtls`, `build` with the real libraries, Android build, APK, any phone, Capacitor webview, real push, Supabase, Render, load test, CI.
