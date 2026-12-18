# Living Thread and Orb: final report

Date 2026-12-10. All results are **automated, local, desktop Chromium 1243 (software rendering)**. Nothing here was run on an Android device. This is not a claim of production readiness.

## 1. What was there and what I found
See `docs/LIVING_THREAD_ORB_AUDIT.md`. In short: the Home "3D Thread" was a flat, non-interactive SVG ribbon animated by sliding layers; the Orb is a mature canvas-2D pseudo-3D engine. I kept the Orb unchanged and rebuilt the Thread's rendering.

## 2. What changed
| File | Change |
|---|---|
| `web/thread.js` (new, ~330 lines) | The Thread engine: 3D geometry, depth bands, moods, interaction, lifecycle. |
| `web/app.js` | `thread()` now emits a host `<div class="thread" data-known>` containing the old static SVG (as `.thread-static`, the instant first paint and the no-canvas fallback); `threadMotion()` calls `Olora.threadMount(root)`; the WAAPI animation code was removed. |
| `web/styles.css` | New `.thread` / canvas / tip rules; old animation rules removed; reduced-motion rule kept. |
| `web/load.js`, `scripts/build-web.mjs`, `scripts/offline-shell.mjs`, `web/update.js` | register `thread.js` (after `orb.js`). |
| tests | new `apps/api/tests/e2e/thread.e2e.mjs`; `nav.e2e.mjs` selector; loader/perf/load lists. |

## 3. Design
**Geometry (PASS).** Two twisting ribbons of strands (8 / 10 / 14 strands by device level), a quarter turn apart, around a gently curving 3D spine. Each strand is a pure function of (ribbon place, position along it, time): no randomness, nothing to jump. The structure pinches at both ends and swells to a lens. Where one ribbon fans open the other is edge-on, so it reads as one woven, twisting form, not a tangle. Perspective projection with yaw/pitch camera; 44-72 samples per strand.
**Materials and lighting (PASS, subjective).** Five depth bands per strand, stroked in the theme's own `--text-3`, `--text-2`, `--text` (no new palette), thicker and brighter toward the camera; accent (`--accent-mark`) only for focus, the waiting light and the ripple. No glow, no gradients, no particles. Judged by eye from screenshots in both themes; design taste is the user's call.
**Animation (PASS).** A slow wave travels along the structure, spine and twist drift on one shared clock; amplitude, speed and opacity ease between moods with exponential smoothing; the clock, camera and smoothed mood persist across page redraws, so nothing restarts. Idle is quiet (about 0.6 of full amplitude), active is livelier, waiting adds one slow light along a few strands and a knot that breathes (a breath every 3.2 s, no flashing). Loading and error are still. Reduced motion: no loop, states change at once, one still picture drawn on demand.
**Interaction (PASS in desktop Chromium; PARTIAL for real touch).** Mouse: the structure leans toward the pointer and settles back by itself (~2 s). Press-drag turns it, bounded (±0.9 rad), springing back on release. `touch-action: pan-y` keeps vertical scrolling with the browser; a drag starts only when the movement is mostly horizontal. Tapping a dot shows a small note with the person's name and "Connected <month year>" and a "Clear" button; the strand focuses (accent), the rest dim. Real touch hardware was not tested; the logic uses pointer events, which Chromium also drives for touch.
**Orb integration (PARTIAL).** Same technique (plain canvas, perspective projection, damped springs), same ink-on-theme colouring approach, same reduced-motion rule (including the in-app switch), same "draw only while visible" rule. The Orb itself was **not modified**: no new focus, path-highlight or selection work was added, because the audit found those already present. The two are never shown together at large size (Orb stays on Connections).
**Real data and events (PASS).** Dots = the person's own confirmed connections (up to 40), ordered by confirmation date, so a dot keeps its place. Moods come from the existing `threadFacts()` (real counts). New: when the confirmed count genuinely rises between two loads, one soft ripple runs and the new dot grows in; the first load of a number never ripples. No invented activity, no names of anyone who is not a confirmed connection, no private or intermediary data, no new event architecture. The strands carry no meaning and nothing says they do.

## 4. Performance and lifecycle
- One instance, one `requestAnimationFrame` loop, started only when the thread is visible (IntersectionObserver) and the page is not hidden; stopped on `visibilitychange`, off screen, when released, and on context loss. Redraws of the page hand the same instance over (verified: 6 forced redraws leave 1 loop).
- No allocation in the frame loop (typed arrays per level, reused; the only per-frame objects are two small reused arrays). Draw calls: K x 5 strokes + a few extra. Frame cap by level (30 / 45 / 60 fps), display rate only while a pointer is involved. DPR capped 1.25 / 1.5 / 2.
- Adaptive quality: the starting level comes from `deviceMemory` / `hardwareConcurrency`; it steps down after 90 frames averaging > 7 ms and steps back up (never above the start level) after sustained < 2 ms. Not indiscriminate: it follows measured cost.
- Measured draw cost (software-rendered headless Chromium on the sandbox CPU, 4 s average): level 2 (14 strands) 0.22 ms/frame at ~60 fps; level 1 0.18 ms; level 0 0.13 ms at ~30 fps. **These are not Android numbers.** Battery and thermal effects were not measured.
- Fallback: if a 2D context cannot be created, the static SVG stays (tested). WebGL is not used, so there is no WebGL fallback or WebGL context-loss path; 2D `contextlost` / `contextrestored` are handled (tested with synthetic events; a real GPU context loss was not induced).

## 5. Tests (exact commands and results)
| Check | Command | Result |
|---|---|---|
| Typecheck | `npm run typecheck` | PASS |
| Unit | `npm test` | PASS 322/322 (loader order test updated for `thread.js`) |
| Thread browser journey | `E2E_ONLY=thread E2E_CHROMIUM_PATH=... npm run test:e2e` | PASS |
| Full browser suite | `E2E_CHROMIUM_PATH=... npm run test:e2e` | PASS 32/32 journeys (31 before + `thread`), exit 0. An earlier full run stopped at `nav` (its accessibility audit flagged the new canvas as unnamed; fixed by exempting `aria-hidden` decorative canvases in the audit), and a later one hit a one-off 15 s timeout in `university`, which passed alone and in the final full run. |
| Build | `npm run build` | PASS |

`thread.e2e.mjs` covers: initial render and no dots with no connections; the loop animating with exactly one loop; 6 forced redraws; 5 navigate-away/back cycles (released off Home, no stale loops, one live instance); hidden page stops frames and resumes; pointer lean and return; drag bounded and returning; vertical movement is not a drag; `touch-action: pan-y`; dots = confirmed connections (mocked API), tap opens the note with a real name, Clear restores the default; a newly confirmed connection grows its dot; widths 320 / 390 / 768 / 1280 and landscape 844x390 (no sideways scroll, no clipping, navigation present); accessibility audit; a 4 s long-run check (no growth in loops/instances); synthetic context loss and restore; reduced motion (no continuous frames, picture still drawn); no-canvas fallback.

## 6. Requirement status
| Requirement | Status |
|---|---|
| Audit (`LIVING_THREAD_ORB_AUDIT.md`) | PASS |
| Thread geometry, material, lighting | PASS (aesthetic judgement is the user's) |
| Animation states and transitions | PASS |
| Pointer interaction | PASS |
| Touch interaction | PARTIAL (pointer-event logic tested in Chromium; no real touch device) |
| Tap a dot reveals info; reset | PASS |
| Orb integration | PARTIAL (shared language; Orb code unchanged) |
| Real data and events | PASS |
| Performance engineering | PARTIAL (desktop software-render timings only; no Android, battery or thermal data) |
| WebGL fallback / WebGL context loss | N/A (no WebGL); 2D fallback and 2D context-loss handling PASS (synthetic) |
| Responsive (320, 390, 768, 1280, landscape) | PASS in Chromium viewport emulation; NOT RUN on physical devices |
| Home composition (four tabs, no new cards) | PASS |
| Accessibility (aria-hidden canvas, sentence kept, reduced motion) | PASS for automated checks; PARTIAL: dots are not keyboard-reachable (the same people are listed in Connections) |
| Memory leaks over long sessions | NOT RUN beyond the 4 s and repeated mount/unmount checks |
| Android performance | NOT RUN |

## 7. Remaining limitations
- Not tested on a real Android phone: frame time, thermal behaviour and touch feel are unknown. Treat the adaptive levels as unproven there.
- The tap note is pointer-only. Keyboard and screen-reader users get the same information from the sentence and the Connections tab.
- The Orb was not touched; deeper Orb work (e.g. a shared material pass, path highlighting beyond what exists) remains open.
- Band boundaries are quantised (5 bands), so a very close look shows brightness steps along a strand.
- The sign-in screens use the same engine in a decorative, dotless form.
