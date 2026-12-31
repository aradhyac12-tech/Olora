# Phase 2A completion report

| Item | Status |
|---|---|
| A1 access and errors | PASS (access e2e, 5 error cases; session e2e for expired tokens) |
| A2 contact privacy | PASS for server-keyed HMAC design; OPRF not built (documented limit) |
| A3 performance | PASS at 200,000 users (1.6–2.8 ms vs 91–132 ms) |
| A4 synchronisation | PASS: 0, 1, 100, 250, 1,000, 1,001, 10,000 contacts, dropped connection, resume, stop (unit + contacts e2e) |
| A5 nearby | PASS (6 pg tests) |
| A6 Android permissions | PARTIAL: manifests split and reviewed; Contact Picker not built; no native build or device test (BLOCKED) |
| A7 infrastructure | PARTIAL: F-12 and F-13 fixed; F-14 and F-17 need your action; 10 `innerHTML` uses not individually reviewed |

Tests run for this report: typecheck clean; unit 155/155; Postgres migration suite incl. 0032 up/down/re-apply PASSED; pg integration 208/208; build OK; e2e signin, access, update, session, contacts, ux, engage, setup, home, speed, polish PASSED (earlier clean full run also passed relationships, trust, orb, notices, gestures, admin). The whole e2e sequence was not repeated after the last edits (CSP narrowing, scan Stop, session journey).
New this round: migration `0032_push_outcome`; `scripts/build-web.mjs` CSP; `web/contacts.js` and `web/network.js` Stop; `scripts/ota.mjs` and `ota.test.ts` list `OloraContacts` (a unit test failed on it before this fix).
