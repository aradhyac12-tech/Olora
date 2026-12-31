# Home Thread restored, Orb redesigned (2026-12-18)

## What the history shows
No Git repository exists, so nothing could be recovered from Git. Evidence is the audit and report of 2026-12-10 (`docs/LIVING_THREAD_ORB_AUDIT.md`, `..._FINAL_REPORT.md`), `web/thread.js`, the original `thread.e2e.mjs` and nav test (taken from the older `olora-thread.zip`).
- The Home Thread of 10 Dec is a perspective-projected braid of strands on a canvas 2D context (no WebGL), with a dot per confirmed connection. Dots are tappable (name, "Connected …", Open). It moves with the mood from real counts, ripples when a connection is added, and turns when dragged. The earlier SVG version was flat and not interactive.
- The 17 Dec change replaced it with a people strip. **That was a mistake for this brief; it is reverted.** `thread.js` is the 10 Dec file plus one small difference (dots carry the connection id so Open works).
- I found no code for "Your world, lately", "A thread worth following" or "The Next Chapter". They exist only as ideas in the brief. The journal screen was retired earlier (`discover.js`, comment near line 147). Nothing was reconstructed for them.

## Responsibilities
- **Thread (Home):** your relationships as an organic strand. Its dots are real connections. It moves for: touch, something waiting for you, something new, or a new connection.
- **Orb (Connections, "Your network"):** a geometric globe for looking at and managing your network (modes, list, search, paths). It does not tell the relationship story.

## Thread changes
- Restored on Home (`homeTab`).
- **Rests when nothing is waiting or new** (moods quiet and empty) and wakes only on touch, then settles back. Before, it moved forever. Reduced motion is unchanged.
- Not changed: strand geometry, materials and composition. The brief asked for a quality redesign of these; I did not do that and cannot claim it.

## Orb changes (`web/orb.js`)
- Shell: an 80-facet icosphere in flat graphite shades with a violet cast, crisp edges, faint back edges, a thin violet rim. It replaces the dotted lit sphere and halo.
- Removed: idle spin, the breathing halo (now a fixed halo), travelling lights on links, and orbit beads. Soft shadows and specular highlights on people were removed. The Pause button is hidden, as there is nothing to pause.
- Kept: all interaction (drag and throw, tap to choose, list, search, modes, routes, entrance and live add/remove).
- It now draws nothing at rest (tested).
- Not done: faceted treatment of the people nodes (still discs with photos); no Android device measurement.

## Suggestions on Home
`peoplePreview` already used the unified `/v1/discover/people` call. It now shows two labelled groups from that one list: "People you may know" (with reasons) and "People worth meeting". "View profile" opens the profile, where connect and introduction actions and their eligibility rules live. No second recommendation system was added. The Thread does not draw suggestions (no radial photo graph, as asked).

## Bugs found and fixed on the way
- Trust Center threw (`S.affiliation` removed by me, still called). It broke any journey that opens Verification (orb, trust and others).
- `university.js` missing from the load and perf test lists.
- Stale test selectors: Education chip, APK link (now a button).

## Tests (this session)
Typecheck clean; unit 300/300; `npm run build` OK. Backend was not changed, so the PostgreSQL suite was not re-run. Browser journeys, run against local PG, desktop Chromium:
- Passed: idv, tap, profilegate, thread (extended), load, explore, quality, a11y, a11y2, signin, passkeystate, nav, onboard, access, session, directory, xss, contacts, orb, notices, speed, polish, gestures, admin, update, engage, setup, home, notif, cookie, cookiesplit.
- Failing (not fixed): **relationships** (privacy toggle step gets 400 from `/v1/trust/privacy`), **trust** (identity-check step, stale after the IDV rework), **ux** (people-lookup step further on; the Education step was fixed).
- No Android device was used; performance numbers come only from headless Chromium.

## Update: Thread geometry matched to the reference image (2026-12-18)
The user supplied a reference: a lens-shaped bundle of many hairline strands, tight at both edges, with scattered white points and a few soft grey discs.
- `thread.js` geometry replaced: 72 / 120 / 170 strands by quality level (was 8–14 braided strands), each a fixed fibre with its own place across the bundle and wiggle (deterministic, no randomness); neck at both ends, lens in the middle, edge to edge; hairline strokes.
- Dots: **bright larger dots are still one per real connection (tappable)**. New: 120–260 tiny specks and a few soft out-of-focus discs. They are fixed texture with no meaning and are not tappable. This is decoration to match the reference.
- Unchanged: moods, rest behaviour, drag, tap and Open, ripple on a new connection, reduced motion, one-instance lifecycle, adaptive quality.
- Checked by rendering at phone width (headless Chromium) and comparing against the image; draw cost about 1.5 ms per frame at the top level on this machine. Not measured on Android.
- Browser journeys re-run after this change: thread, nav, explore, a11y, quality, home pass.
