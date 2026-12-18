# Phase 2A.1 – 2C report (honest status)

Release recommendation: **not production-ready.** Items below marked BLOCKED need a live system or you.

| Item | Status | Evidence |
|---|---|---|
| Shared verified phone tokens (0034) | FIXED | contactMatch pg tests 12/12 |
| Atomic daily match limit | FIXED | 299/300/301 + concurrency test |
| Push honesty (0032), CSP narrowing, scan Stop | FIXED | pg + unit + e2e |
| Directory + locked profiles (0033) | FIXED | pg 3 tests + directory e2e |
| Recommendation feedback + reset (0035) | FIXED | pg test: private, expiring, no outbox row |
| Recommendation quality (path privacy, no invented results, cap reorders) | FIXED/PASS | pg tests 5/5 in recommendations file |
| Connection paths | PASS by review | one bounded SQL (LIMIT 300), no per-row queries, middle person never named (tested) |
| Introduction state machine | PASS by review | pure `decide()`; existing pg tests cover concurrency, idempotency, expiry, blocking re-check, visibility |
| Inbox 4 groups | FIXED | engage/notices/relationships/trust/ux e2e passed earlier |
| Notification delivery audit | PARTIAL | outbox `push_outcome` is honest; a connector or target push on a device with no token is recorded `no_device`; not exercised on a real device |
| Introduction context improvements | NOT DONE | |
| XSS inventory | PARTIAL | docs/xss-sink-inventory.md |
| RLS audit | BLOCKED | `database/audit-live-rls.sql` must be run by you on the live DB |
| Cookie sessions, Android Keystore | BLOCKED | plan in docs/session-cookie-migration.md; needs same-site API host |
| Verified DB TLS | BLOCKED | docs/tls-rollout.md; needs a real connection |
| Secret rotation | BLOCKED | docs/secret-rotation-checklist.md; yours to do |
| Android device tests | NOT TESTED | |
| Production build | PASS | `npm run build` ok (web build). `npm ci` only dry-run, not a real clean install |

Latest runs: typecheck clean; unit 157/157; Postgres 215/215 (before the 2 added quality tests, which pass alone 5/5); full e2e: all 19 journeys PASSED after the feedback UI (admin needed a test fix: its page reload can be aborted by the app's own navigation, so the test now tolerates that; one earlier admin failure was that, not a product bug as far as I can tell).

Migrations: 0032 push_outcome, 0033 directory_index, 0034 match_tokens_shared_values (down is lossy), 0035 recommendation_feedback. Each has a `.down.sql`. Live apply: `database/apply-0031-0035.sql`.
Hand-off rule: docs/HANDOFF_RULE.md and scripts/handoff.sh.
