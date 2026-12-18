# The Connection Path (introduction routes redesign)

People first, relationship second, the thread as the visual language, privacy always. A still composition: nothing animates.

## What was there
`O.routeMap` (web/network.js) drew an SVG graph (later a dark panel of nodes) plus an "All routes" list. Route data comes from `POST /v1/search/by-username`
(`apps/api/src/social/routes.ts` -> `SearchService` -> `StrengthService.routes`). Ranking is unchanged: requestable routes first, then by estimated chance, then fewer steps.

## What it is now
- One row per route, best first. Each row is one button: **You -> introducer -> person to meet**, real profile photos, joined by a lens of 8-18 hairline threads (0.5px, pinched at both ends, SVG with `vector-effect: non-scaling-stroke`).
- Chance is shown by density and brightness **and** by the words "Good chance / Fair chance / Lower chance" above the row.
- The selected route has a restrained violet frame (inset 1px, no glow, no shadow). Its **"Why this route?"** panel opens directly under it: only your own tie with the introducer ("You are connected to Alex", how long, people in common, shared community/university) and the existing **Ask [name] to introduce you** button (the existing introduction workflow and endpoint; nothing new).
- Longer paths: dashed threads, an anonymous dashed endpoint labelled exactly **"Private · not shown"**, the heading "Longer path", no chance label, no Ask button.
- Missing photo: a plain silhouette (never initials). A photo that fails to load falls back to the silhouette through a delegated `error` listener (no inline handlers).

## Privacy (enforced on the server)
- The response names only the first step. Nobody beyond them is in the JSON: not an id, name, username or photo. `strength.integration.test.ts` asserts the id, display name and username of the middle person are absent from the whole response.
- Removed from the response and the screen: the line about how the introducer handles introductions with others. The introducer-to-target tie, the target's record and common-people counts feed the chance band but are never returned.
- Connector photos come from the requester's own confirmed connections (already visible in their connections list).

## Accessibility and CSP
Rows are real `<button>`s (>= 44px, tested), `aria-pressed`, `aria-expanded`, `aria-controls`, labels such as "Route through Ben Okafor, good chance, you can ask them. Selected". Longer-path labels say the rest of the path is private. Keyboard: Tab, Enter/Space. Visible focus ring. No inline styles anywhere in the list (tested: zero `[style]` nodes; CSP is `style-src 'self'`). No animation, so reduced motion needs nothing special.

## Tests
`apps/api/tests/e2e/orb.e2e.mjs` (rows, order, selection, detail position, photo vs silhouette, no initials, private label, no chance on private, no hidden name in DOM/aria, 44px targets, keyboard, no inline style, no side scroll on phone and desktop), `apps/api/tests/pg/strength.integration.test.ts` (privacy of the response, no chance on private paths, photo, duplicate request refused).

## Limits
The unselected rows are drawn the same way for every route, so a very long list (more than 8) is truncated with a note. The photo fallback after a failed load was not exercised in a browser test. Not tested on a real Android device. No production evidence.
