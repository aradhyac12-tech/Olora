# OLOra Discovery Excellence — status report (partial)

Honest status: **only Phase 1 (backend) and a minimal Home hookup are done.** Everything else in the master brief is NOT STARTED.

## Problem and root cause
`OpportunityService.people()` browse mode only returned members who had a signal (mutual path, shared community, shared interest, offer match). Eligible, discoverable members with no signal were never selected, so they never appeared.

## Change (PASS, tested on real PostgreSQL)
- `POST /v1/discover/people` now returns `people` (personalized, unchanged) plus `discoverable` (tier 2), from the same service. No second engine.
- Tier 2 uses the existing eligibility rule (active, discoverable, username, no block either way, no hiding restriction, not the viewer, not already connected), and additionally excludes live pending requests either direction, dismissals (90 d), expiring private feedback, people already in the personalized section, and usernames in a new `exclude` list.
- Honest label: reason `{kind:'discoverable', text:'Discoverable on OLOra'}`; nothing invented.
- Fair rotation: least shown, then least recently shown, then profile completeness, then a per-viewer hash. Exposure is recorded.
- New optional body fields: `limit` (1–24, default 12), `exclude` (≤80 usernames). Searches never add the section.
- Home's "People worth knowing" shows personalized first, then discoverable members, with an accurate subtitle.
- Files: `apps/api/src/discovery/opportunities.ts`, `apps/api/src/contracts/trust.ts`, `web/discover.js`, new `apps/api/tests/pg/discovery.fallback.integration.test.ts` (4 tests: fallback, privacy matrix, paging/no duplicates/bounded limit, fairness). No DB migration.

## Results
- typecheck: pass. unit: 322/322. pgstore: 379/379 (CI minimum raised 375→379). web build: ok.
- Browser E2E, `test:db`, `test:pgtls`: NOT RUN this turn.
- Live production diagnosis: BLOCKED (no production DB access; nothing queried).

## NOT DONE (status NOT STARTED)
Phase 0 audit doc; Find People redesign; person-card upgrade; ranking evaluation suite; Connections/Atlas; Introduction Bridge reliability tests; visible Thread redesign and real Orb upgrade (with screenshots); Thread/Orb and Connections/Bridge reports. Not production-ready as a whole.

## Update: Find People and E2E (same day)
- Find People now shows "Recommended for you" and "Discover on OLOra" (same service as Home) with a stateless "Show more" (uses `exclude`). Files: `web/discover.js` (`O.discoverSection`, `discoverMore`), `web/app.js` (`searchTab`).
- E2E, run one journey at a time: PASS for all journeys except `thread`, `load`, `explore` (not re-run this session) and `university` (FAIL here: it needs a host the sandbox blocks and its reviewer queue stays empty; it passed in an earlier full run). Two tests were adjusted for intended behaviour: `engage` (Home now shows honestly labelled discoverable members instead of "No suggestions yet") and the `a11y2` measurement now ignores controls inside closed disclosure menus.
- Still NOT DONE: person-card redesign, ranking evaluation suite, Connections/Atlas, Bridge tests, Thread/Orb visual upgrades, other two reports.

## Update: Thread (PARTIAL)
`web/thread.js`: three interwoven ribbon systems (120° apart, was two), larger radius, ~1.45 more twist turns, thicker strokes. Harness screenshots (light and dark, one size only) reviewed by eye; `thread` e2e PASS. Not done: central structure/glow, before/after at 320/390/768/1280, Orb upgrade.

## Update: Orb (PARTIAL)
`web/orb.js`: people drawn as lit spheres (specular highlight); "recent" mode uses green rings and "timeline" mode amber rings, so modes differ visibly. `orb`, `explore`, `polish` e2e PASS. Not screenshot-reviewed. Not done: edges/clusters/path highlighting, camera transitions, empty/loading states.

## Update: evaluation (PARTIAL)
`discovery.evaluation.integration.test.ts` (real PG, 16 synthetic members, 6 excluded by privacy/state): coverage 1.00 in 4 rounds of 4, duplicate rounds 0/4, exposure spread 1, privacy violations 0. Precision@k, dismissal and conversion rates NOT measured (no ground truth). CI minimum for PG tests raised to 380 (not re-verified in a full run).

## Update: Home people cards
Home ("People on OLOra", below the Thread) now shows every eligible member as portrait cards (photo or initial, name over the photo, one honest reason, @handle, View profile, private feedback), personalized first, then discoverable, with Show more. The same list was removed from Find People (which keeps search, need-based search, nearby/contacts). Home/engage/a11y2/polish/nav e2e PASS. Card previewed from a static sample at 390 px, not with real photos.

## Update: user list of 11 Dec (status)
- PASS (tested): three-dots menu on suggestions (mutual connections, introduction, Block, private feedback) with `POST /v1/discover/block` (PG test: only visible people, mutual invisibility, unblock restores); minimal Find People (one search bar with filter inside: Everyone, @ Username, University, Nearby, Contacts) and removal of "More ways to connect" entries; regional university seed `database/seeds/universities_regional.sql` (71 universities, IN/KG/UZ/RU, idempotent, searchable; PG test); mandatory profile photo + headline + place when `profileRequired` (default on in production, off elsewhere; e2e `profilegate`); Introduction filter spacing; passkey message made accurate.
- PASS: PG store tests 382/382 (after fixing the auth-options expectation); e2e journeys run one at a time all PASS except `university` (needs an external host the sandbox blocks; not run here). `ux` failed once and passed on re-run (flaky details toggle).
- PARTIAL / NOT DONE: MyEDU verification needs server settings (see `docs/MYEDU_SETUP_STEPS.md`; NOT verified, server access blocked); notifications (push needs a Firebase service account on the server and a matching app build; not touched); reading contacts failure now shows the technical reason, root cause unknown without the device; the passkey "sign in again" loop: cause unconfirmed (account without a password needs a sign-in within 15 minutes); occupation "student" option and the step-by-step verification wizard NOT done; Blocked people already exists under Profile > Privacy and trust.

## Update 2026-12-11 (admin, privacy, verification)
- Admin: one "Admin" entry in Profile; Admin home groups sections (People and safety, Verification, Community, Product). PASS (admin, trust e2e).
- Privacy: removed retention card, "Also" card, and the "invite someone" and "email confirmed" toggles from the UI; blocked people, communities, nearby/contacts have their own Profile rows. NOTE: UI only; existing accounts with those values set to false are not migrated server-side.
- Verification: one-by-one wizard (Username, Email, Mobile, University) with red/green icon badges; done steps are not asked again. A "student" occupation option is NOT built.
- Results: typecheck, unit 322/322, e2e PASS: trust, admin, a11y, a11y2, nav, polish, setup, notif, engage, home, profilegate, university. Full 13-minute e2e run not repeated. Contacts read error, push notifications, passkey loop, MyEDU server config: still NOT FIXED/NOT RUN.

## Update 2026-12-11 (late): remaining items
- Passkey: add window for Google-only accounts widened from 15 minutes to 24 hours (the device's own fingerprint/screen-lock check still applies); message fixed. PG test updated. NOT verified on a real phone.
- Student occupation: added in the form (stored as status "other", title "Student"; no migration needed).
- Contacts: reader retries with a second request shape and the error now names the failing stage in brackets. Root cause still unknown without the device.
- Notifications: the "Get notified on your phone" card now appears on Home and Introductions for new app users. Push while the app is closed still needs a Firebase service account on the server (NOT done).
- MyEDU: needs server settings and a virus scanner (docs/MYEDU_SETUP_STEPS.md); NOT done, I did not change production settings.
- Tests: typecheck, unit 322, pgstore 382/382, e2e PASS home engage nav setup notif a11y a11y2 trust.

## Update 2026-12-15: cold starts
- The app pings /healthz as soon as it starts (and when it returns to the foreground), retries for up to ~90 s, and re-asks everything that failed the moment the server answers.
- Saved answers for this person (connections, profile, People on Home, insights) are shown at once; they expire after 24 h, are wiped on sign-out, and exclude introduction messages. Block/dismiss also updates the saved list.
- Orb and Thread were already drawn from saved connections; they now no longer wait for the server.
- Tested: engage (new cold-start check with the API unreachable), orb, thread, home, load, a11y, nav, quality: PASS. Real Render sleep/wake timing: NOT measured here.

## Update 2026-12-15 (Thread and Orb)
- Thread: tapping a dot now offers an **Open** button that jumps to that person on Connections.
- Orb: **Find a person** box in the list under the orb; typing narrows the list and turns the orb to the first match.
- Not built: Thread recency ("Reconnect"). The connections data has no last-interaction field, and connection age would be misleading. It needs a new server field first.
- Not built: animated intro path on the route orb.
- Checks: thread, orb, home, a11y, a11y2, polish journeys pass; build ok. Typecheck, unit and PG suites were not re-run after these web-only edits.

## Update 2026-12-16 (Admin)
The Admin home went from 11 rows to at most 7, in three groups. Reports and Appeals share one entry; Identity checks, Affiliations and University evidence share one entry (Verification); Institutions and the University directory share one (Universities). Each shared entry has a switch at the top. Only the tools a person's role allows are shown, and no server rule or permission changed. Journeys admin, trust, university, reviewer, a11y, a11y2 and polish pass.

## Update 2026-12-16 (Verification screen made shorter)
Verification now shows: the four badges with one status line, the next step to do, identity check (if the server offers one), one "Your verifications" list with "What others can see" folded inside, and a folded "More ways to verify" holding affiliation and communities. Removed: the repeated per-step rows, the "not a score" and "only current claims" notes, and the long intros. The folded section keeps its state when the screen redraws. Journeys trust, quality, ux, polish, a11y, a11y2, university, reviewer, home and engage pass.

## Update 2026-12-16 (Education screen)
Shorter: one line about the MyEDU password instead of a notice plus a sub-line; the add form shows University and Connection, with faculty, programme and years folded; each record keeps its title, level, progress and the next action, and folds "Privacy and delete"; the redundant "self-declared" sentence, the appeal note and long occupation notes are gone. The evidence progression is unchanged. Journeys university, reviewer, trust, quality, polish, a11y, a11y2 and setup pass.
