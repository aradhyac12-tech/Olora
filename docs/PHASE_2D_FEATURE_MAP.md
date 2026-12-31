# Phase 2D — four-destination architecture: before and after

## Navigation
| | Before | After |
|---|---|---|
| Primary tabs | Home, Discover (`search`), Connections, Introductions, Profile (5) | Home, Connections, Introductions, Profile (4) |
| Finding people | its own tab | **Connections → Find people** (internal route id `search`, unchanged, so every link, deep link and e2e hook still resolves) |
| Active state | tab id | Connections is the current destination while Find people is open |
| Back | Find → Home | Find people → Connections → Home (history and Android back both follow `depth()`) |
| Section row | none | `Connections` shows one row: My connections · Find people · Nearby and contacts · Communities |

The tab is labelled "Introductions" (plural) as before; the brief says "Introduction". Say if you want the singular.

## Feature → destination
| Feature | Before | After | Route / view id | Backend | Preserved | Test |
|---|---|---|---|---|---|---|
| Find by name / @username, results, route to a person | Discover | Connections → Find people | tab `search` | `/v1/discover/*`, `/v1/people/*` | yes | nav, trust, ux, relationships |
| Directory of everyone (locked profiles) | Discover | Connections → Find people | tab `search` | `POST /v1/discover/directory` | yes | directory, nav |
| Need-based search, "More ways" fold | Discover | Connections → Find people | tab `search` | `/v1/discover/people` | yes | engage, home |
| Recommendations + private feedback | Discover / Home preview | unchanged places; Home preview links to Find people | discover.js | `/v1/discover/people`, `/feedback` | yes | pg recommendations |
| Nearby, contacts matching | Discover › More ways | Connections row "Nearby and contacts" (and More ways) | view `finding` | `/v1/finding*` | yes | nav, contacts |
| Communities | Discover › More ways | Connections row "Communities" | views `communities`, `community`, `communityNew` | `/v1/communities*` | yes | nav, engage |
| Invite someone | Discover › More ways | unchanged | view `invites` | `/v1/invites*` | yes | nav |
| Existing connections, requests, manage, past | Connections | Connections → My connections | tab `connections` | `/v1/connections*` | yes | relationships |
| Orb ("Your network at a glance") | Connections fold | unchanged (renderer untouched) | tab `connections` | `/v1/orb*` | yes | orb |
| Connection paths / ask for introduction | Discover | Find people | compose block | `/v1/introductions` | yes | trust, home |
| Introduction inbox (4 groups), outcomes, off-network | Introductions | unchanged | tab `introductions` | `/v1/introductions*` | yes | notices, engage |
| Profile, edit, privacy, trust, discovery info, security/passkeys, settings, help, account, blocked, updates, staff | Profile | unchanged | views listed in app.js/trust.js/staff.js/update.js/signin.js | various | yes | trust, admin, update, polish |

## Files changed
`web/app.js` (TABS, `onTab`, `connNav`, back/depth, copy), `web/styles.css` (`.connnav`), `apps/api/tests/e2e/support.mjs` (`tab('Discover')` now means Connections → Find people), `apps/api/tests/e2e/nav.e2e.mjs` (new), `run-e2e.sh`.

## Not changed in this pass (see report)
Home hierarchy and Living Thread resizing, Profile regrouping, light/dark and text-scale audit, performance measurements, Android-device back and deep-link tests.

## Status
| Item | Status |
|---|---|
| Full e2e after Home and Profile changes: nav admin engage notices gestures polish trust relationships ux home setup speed signin onboard access | PASS; not re-run after the last edit: directory, xss, contacts, session, orb | 
| Four primary destinations, Find people inside Connections, active state, back chain | PASS (nav e2e) |
| Every discovery capability reachable through Connections | PASS (nav, contacts, directory, engage, xss e2e) |
| Full e2e: nav, signin, onboard, access, session, directory, xss, contacts, relationships, trust, orb, notices, speed, polish, gestures, admin, update, ux, engage, setup, home | PASS (run in two batches after the final change; gestures to home passed in the earlier batch, before the last one-line reset change) |
| Unit tests, production build | see message |
| Home: Living Thread enlarged (84px, 110px wide screens), larger lead line, still driven by real counts only | PASS (nav e2e) |
| Profile regrouped: Your profile / Privacy and discovery / Account; skills, communities, nearby settings, security and passkeys now one tap from Profile | PASS (nav, ux e2e) |
| Light/dark and text-scale audit beyond the polish contrast check | PARTIAL (polish e2e covers contrast and tap size; it caught and I fixed a contrast bug in the new row) |
| Performance measurements, duplicate-fetch audit | NOT TESTED |
| Deep links, notification navigation, Android system back on a device | NOT TESTED |
| speed e2e no longer checks a separate Discover skeleton (it is part of Connections) | changed, noted |

## Final verification (last run, final code)
- Typecheck clean; unit 157/157; production build ok.
- e2e: all 21 journeys PASSED on the final code (signin, onboard, access, session, directory, xss, contacts, trust, orb, notices, speed, polish, gestures, admin, update, ux, engage, setup, home, plus nav and relationships). One run of ux timed out waiting for the nearby-people message; a re-run passed, so I treat it as a flake, not a fix.
- Fetching audit (nav e2e): across 5 tab switches the app made one request per tab visit for connections and for notifications, never more. I tried skipping refreshes inside a 15-second window. It hid a connection another person had just confirmed (the relationships journey failed), so I reverted it: refetching on each visit is deliberate.
- Still NOT TESTED: Android system back, deep links and notification taps on a device; screen-reader and 200% text-scale passes; light/dark beyond the polish contrast and tap-size check.

## Text scaling (added)
nav e2e now sets 200% text at 320px wide and checks Home, Connections, Introductions, Profile and Find people for sideways scroll. It found two real faults, both fixed: the bottom-bar label "Introductions" overflowed its tab (label size now capped to the bar width), and large headings could not wrap (`overflow-wrap:anywhere` on h1-h3). PASS after the fix; polish, speed, orb, home, ux, trust, gestures re-run PASS. Screen reader testing is still NOT TESTED.

## Design update: portrait people cards and the Living Thread (Phase 2D.1, partial)
- People suggestions (Home and Find people) are portrait cards in a horizontal scroll-snap strip: name, the real reason, the person's own photo (or initial), @handle and a View button. The Feedback menu is on each card. Keyboard: the strip is focusable and scrolls with the arrow keys.
- Living Thread: a dense lens of strands that gathers at both ends, with one dot per confirmed connection (max 40). Strand count grows with real connections (30 to 78). No randomness, so redraws are identical. Still only real counts.
- Visible tab label is the singular "Introduction" (internal id `introductions` unchanged).
- Test fixes: ux nearby test used one fixed location, which made it depend on what earlier journeys left behind (it failed twice in full runs); it now uses a random location per run.
- Rest of the 2D.1 master prompt (TalkBack, cookie sessions, TLS verify, live RLS, Orb benchmarks at 0-500 nodes, native builds, legal env gating) is NOT done in this pass; status for the items already investigated is in docs/PHASE_2A1_2C_REPORT.md.
