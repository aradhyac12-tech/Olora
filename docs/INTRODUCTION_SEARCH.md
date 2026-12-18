# Introductions: finding people (2026-12-18)

**Problem.** Searching for a member who exists, with correct data, returned nothing.
**Cause found.** A person can be found only if `users.discoverable` is true. New accounts have defaulted to true since migration 0039, but older accounts still sat at false (the column shipped as false in 0001). The search then correctly hides them. This is data, not a search bug.

## Fix
- Migration `0055_discoverable_by_default` sets every active account with a username to discoverable, **except** people whose own audit record shows they switched it off (`relationship_audit_events` `privacy_changed` with `discoverable=false`, or the older trust audit). Defaults are true. Profiles remain locked until a connection is confirmed (unchanged: search results show name and username only).
- Not applied to production by me. Apply after a backup, like 0049-0054.
- Anyone can still turn "Let people find me" off in Profile → Privacy.

## Search bar (Introductions → Start an introduction, and Connections → Find people)
- One field with a search icon, a 44px clear button and a search button; five mode chips (Everyone, @Username, University, Nearby, Contacts) replace the hidden dropdown.
- Searches as you type (from 3 characters, after 320 ms) for Everyone and @Username. Only the results area is redrawn, so focus and caret stay. Enter or the arrow searches immediately.
- Results are compact rows: photo, name, @username, one line, and a status from the server's route answer (Connected, Introduction possible, No route yet), then a chevron to the profile.
- Empty and error messages are explicit. Stale responses are dropped.

## Tests
- PostgreSQL `discovery.default.integration.test.ts`: a new account is found by partial name, surname, username and @username; her profile stays locked; a route exists through a shared connection; the introduction request is created; migration 0055 reveals old defaults and leaves a recorded opt-out private.
- Browser `findbar.e2e.mjs`: new member findable with no setup, live typing keeps focus, minimum length, no-result message, clear, Enter on @username opens the locked profile card.
- Existing tests updated for the chips (nav, support).

## Verification row did nothing (2026-12-18)
- Cause: an earlier build still called a function I had removed with the university feature (`S.affiliation`), so the Trust Center threw while drawing and the tap looked dead. Fixed in the previous zip; the user's build was likely older. Rebuild the APK from the latest source.
- Safety net: a screen that throws now shows "This screen could not open" with a Home button, and logs a warning, instead of nothing. Tested by forcing the Verification view to throw.
- The `trust` browser journey still fails at a staff admin-console step (admin entry missing on Home); that is the admin test, not the user's Verification screen.

## Introduction map (2026-12-18)
When you open a person and ask for routes, the old orb is replaced by a map (`O.routeMap` in `web/network.js`): you on the left, them on the right, and one hairline thread per route between you (the same thread language as Home).
- 2 steps (you, one person who knows both, them): solid thread through the named connector; "Ask … to introduce you" appears for the selected one.
- Longer paths: dashed thread through the first person you know, then unnamed "Someone / not shown" steps. The server names only the first person on a path (privacy rule, unchanged), so deeper people are never drawn by name. These routes are informational: requests only go through someone who knows both people.
- Direct connection: a single solid thread, no introduction needed.
- Up to five routes are drawn; the full list stays below. Tap or press Enter on a person to choose a route; a text panel says exactly how the introduction would work.
- Tests: `orb.e2e.mjs` route section rewritten for the map (3 pickable people, one dashed unnamed step, the longer path cannot be asked, no hidden name in the page, Ask opens the request form).
