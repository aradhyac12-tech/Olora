# Product simplification and UX redesign

Scope: the web client in `web/` only. No backend file, migration, API contract, schema, auth rule, relationship model, recommendation ranking or introduction state machine was changed. No dependency was added.
The action inventory that guided the work is `docs/ux-action-inventory.md`; `scripts/audit-actions.mjs` checks that every `data-do`, form and `go` target has a handler or view (result: none missing).

## What a person sees now

| Tab | Contents |
|---|---|
| Home | Greeting, the Living Thread with one sentence of real state, "Needs your attention" (only when something is pending), up to 3 "People worth knowing", a compact "Recent activity" (only when something happened) |
| Connections | Two sections: **My connections** (the Orb, mode list, connections) and **Find people** (one search field). "More ways to connect" holds Needs-based search, Communities, Nearby and contacts, Invitations |
| Introduction | One inbox with four groups, a visible next action on every card, and a progress tracker taken from the server state. Off-network introductions are a secondary row |
| Profile | Your profile · Privacy and trust · Account and settings · Help and support, then Sign out. Skills and interests are an optional section of Edit profile |

Search is inside Connections; there is no fifth tab.

## Removed from the main UI (backend untouched)
- Home: Journal card, "Your week" card, duplicate stats card, contacts card, "Explore more" card, the always-on notification prompt.
- Connections: the four-chip switcher (now two), the Invite row, the footer paragraph.
- Profile: the eleven-row list (now four groups), Settings rows for Skills, Invitations and Communities.
- Relationship Journal screen and its Home entry (`GET /v1/journal` still exists).
- Per-card dismissal buttons (the `dismissPerson` handler and the exposure memory stay; private feedback moved into one "Not for me" menu).

## Retained and relocated
- Skills and interests → Edit profile, optional.
- Communities, Invitations, Nearby and contacts, Needs-based search → Connections ▸ More ways to connect. Nothing asks for location or contacts until a button inside is pressed.
- Journal history → the Connection timeline mode and the Introduction inbox.
- Phone-notification question → Introduction tab, once, only when the app is the Android one, permission is still "prompt" and the person has at least one introduction.

## Deferred
- Native background push: the code exists (FCM and Web Push services) but native delivery needs an APK with `google-services.json` and `PUSH_NATIVE=1`. The copy now says so when it is off (`pushLive()` in `app.js`).
- Identity verification provider: the Trust Center shows the explanation and request button only when the server reports `available`.
- Staff screens: only reached through existing links; not restyled beyond the shared stylesheet.

## Permission hierarchy (unchanged, now explained)
1. **Account level**: "Let people ask me for introductions" (Privacy ▸ How my connections can involve me). Off means nobody can route a request through you.
2. **Per connection**: each connection's page can turn introductions off for that person only.
Both must allow a request. Three-party consent (Requester, Connector, Recipient) is untouched. On a profile preview the primary action is **Request introduction**; **Connect if you know this person** is secondary. When no route exists the primary action is replaced by a plain statement and "Check again".

## Orb
`orb.js` canvas, haptics, detents and timing are unchanged. Modes are renamed **All connections**, **Recently connected** (30-day window, stated in the note) and **Connection timeline** (oldest first). The selected person panel shows photo or initials, name, relationship type, connected since, introduction availability and one action, "Open connection details". A node does not grant introduction permission and the panel says nothing that implies it. The list under the Orb ("List of these N people") has exactly the same people and the same action, capped at the same 48 nodes.

## Trust Center
Three tabs: Verification (email, optional identity check, organisation affiliations, people who confirmed me), Education, and Help (reports, restrictions, appeals, history). Evidence stays four separate things, never a score.
- Email: states what it shows and that it does not prove who you are; visible to others only through Privacy.
- Identity check: explanation and request button only when `available`; otherwise one honest sentence.
- Community signal: renamed to match the API. Viewers see "Has mutually confirmed connections" only when the owner opted in **and** the signal is present (counterpart with a confirmed email and an account older than N days). It is described as a relationship signal, never identity.
- Privacy controls are grouped as **Who can find me**, **How my connections can involve me**, **What others can see about me**.
Not done: a per-signal expiry and date line for affiliations and community (the API returns dates only for email and identity), and a fuller rewrite of the Verification layout. See limitations.

## Design tokens
See `docs/design-system.md`. `web/styles.css` was rewritten from six stacked layers (67 KB) into one token-driven file (about 55 KB): warm paper and ink, graphite dark theme, one accent, spacing 4–48, radius 8/12/16/full, hairline borders, shadow only on floating elements, 44px targets.

## Home Living Thread
Moods: loading ("Loading your network…", no false quiet state), empty, quiet, active, waiting. Only active and waiting animate, only while on screen and the page is visible, never under reduced motion (system or Settings).

## Tests run (this session, actual results)
| Command | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` | 259 pass, 0 fail |
| `npm run test:db` | PASSED (migrations 0001–0037, constraints, rollback, re-apply) |
| `npm run test:pgstore` | 255 pass, 0 fail, 4 skipped (the previous handoff recorded 0 skipped because its run had TLS available; I did not investigate which tests skipped here) |
| `node scripts/audit-actions.mjs .` | no dead controls |
| `npm run build` | ok |
| Browser journeys (`apps/api/tests/e2e/run-e2e.sh`, system Chrome) | 23 of 24 pass: signin passkeystate nav onboard access session directory xss contacts relationships trust orb notices speed polish gestures admin update ux engage setup home cookie |
| `notif` | **fails**, identically on the original source: it expects headless Chrome to report notification permission "denied" and this environment does not |

The `polish` journey includes the contrast (WCAG AA) and 44px target audit, at 320 to 1280 in light and dark. No threshold was lowered and no test was skipped. Tests changed only where a label or location moved (profile rows, More ways to connect, Request introduction wording, Home mood text) or where the test was already broken: `xss` needed the hostile user to be listable (opt-in since an earlier change) and `nav` expected two Connections chips at 200% text, which the two-chip layout now meets.
The first full run before the redesign failed `nav` (horizontal scroll at 200% text) and `xss`; both pass now.

## Screenshots
`docs/screenshots/after/<state>-<width>-<light|dark>.png`: home, connections, find-people, more-ways, introduction, profile, trust, privacy, person, at 320, 360, 390, 430, 768, 1280. I looked at 320, 390 and 1280 in both themes. The 360, 430 and 768 files were generated but not individually reviewed. `docs/screenshots/before/` holds only the one before-image that was captured (the Home thread); a full before set was not produced.

## Limitations and open items
- Accessibility: automated contrast, target size and label checks pass; no screen reader (TalkBack, VoiceOver) pass was done.
- No real device was used. Android, iOS, push delivery and haptics are untested here.
- Introduction states not in the screenshot set: pending requests in each of the four groups, declined, completed and the Orb "Recently connected" and "timeline" modes. The Orb canvas itself is unchanged and covered by the `orb` journey.
- Full-page screenshots show the fixed tab bar overlapping content; that is a capture artefact.
- Not changed: staff screens, the Help text (it still names the old tab paths in places), `docs/slice-5-4-ux-audit.md` and older reports, which describe the previous interface.
