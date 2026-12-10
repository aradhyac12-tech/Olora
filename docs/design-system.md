# Interface design

The web client is plain JavaScript and one stylesheet, `web/styles.css`. Colour, radius and type values are adapted from the neutral theme of
[Astryx](https://github.com/meta/astryx). Astryx itself (React and StyleX) is not a dependency. Licences: `THIRD_PARTY_NOTICES.md`.

## Rules (redesign, see PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md)
- **One stylesheet, one token set.** `web/styles.css` is organised as tokens, base, shell, surfaces, forms, buttons, lists, status, people, orb, Home, discovery, introductions, feedback, signed-out, getting started, touch. There are no stacked override layers.
- **Colour:** warm paper background and ink text in the light theme; graphite in the dark theme (follows the system, `data-theme` overrides). One accent: the logo periwinkle `#647cff` for decorative marks and a deeper `#3d4fd0` (light) or `#9db0ff` (dark) for text and focus so contrast stays above WCAG AA. Green, amber and red only for status. No composite score colour.
- **Surfaces:** flat, hairline borders (`--line`, `--line-2`). Shadow only on things that float: toast, sheets, pull-to-refresh.
- **Type:** Figtree (self-hosted) for everything; a system serif only for `h1` and the Home lead sentence. Body 15px (14.5px with a fine pointer). Inputs are at least 16px on touch to stop iOS zoom.
- **Spacing scale:** 4, 8, 12, 16, 24, 32, 48 (`--s1`..`--s7`). **Radius family:** 8, 12, 16, full (`--r-s/m/l/full`).
- **Buttons:** one per role. Primary (ink), `.sec` outlined, `.danger` tinted, `.ghost` and `.link` text. Every control is at least 44px on touch.
- **Layout:** one 640px column. Bottom tab bar below 900px, left sidebar from 900px. Four tabs only.
- **Motion:** 140ms state changes. The Living Thread animates only in the "active" and "waiting" moods, only while on screen, and never under reduced motion (system or Settings).
- **Page header:** `O.pageHead(title, sub)`. One title and at most one sentence.

## Components
| Class | Use |
|---|---|
| `.card` | A group of related content. `.card.list` holds `button.rowlink` destinations |
| `button` | Primary. `.sec` secondary, `.danger` destructive, `.ghost` and `.link` quiet, `.small` inline |
| `.chip` | Section switcher; wraps and never scrolls sideways |
| `.pill` | Status: `.ok`, `.bad`, `.mute`, or pending by default |
| `.switch` | A labelled checkbox drawn as a switch |

The browser tests select by the class names above and by button text, so change them together.

## Connection orb
Graphite stage with porcelain nodes (the same in both themes), drawn in `web/orb.js` from the theme tokens. It turns slowly, can be paused, stays still when reduced motion is requested, and every person on it can be chosen by tap or arrow keys. The text list under it carries the same information.

## Speed and touch
- A launch with nothing saved shows the real header and tabs around placeholders shaped like the chosen tab; after 6 seconds it says the server may be waking. Sections load with matching placeholder shapes (`.skeleton`, announced as "Loading…"). A reload keeps the old content on screen.
- When the server cannot be reached, keep content visible and show one notice with "Try again".
- Haptics (`O.haptic`): a light tick for choosing a tab, filter, switch or person in the orb; a firmer pulse before a question about something hard to undo (`O.sure`); success or warning with a result message. Nothing on scrolling or typing. No in-app switch (owner's decision); the phone's settings apply.
- Pressed controls respond at once. Movement stops under "reduce motion".

## Gestures

Based on Android's haptics design principles (rare, crisp, matched to what is on screen) and Apple's "Designing Fluid Interfaces" (follow the finger, keep its speed on release, stay interruptible).

| Gesture | Movement | Felt |
|---|---|---|
| Orb: take hold | Surface stays under the finger | `grab`, once |
| Orb: turning | Front person swells for 0.2 s | `detent` per person, never closer than 70 ms |
| Orb: throw | Glides at the finger's speed (time constant up to 0.75 s) and rests with a person in front; needs 3 or more people | `select` once on landing |
| Orb: catch | Stops under the finger; does not choose anyone | `grab` |
| Question sheet (narrow screens) | Follows the finger, resists upward; closes past a third of its height (96 px at most) or on a flick | `threshold` / `thresholdOff` |
| Pull to refresh (app screens, from the top) | Dial follows with resistance; keeps what is on screen while loading | `threshold` / `thresholdOff` |

With "reduce motion" nothing glides, swells or snaps. Every gesture has a button or key that does the same, except refresh, which also happens on each tab change.

## Back, questions and measurements
- Back (Android button or browser) closes an open question or the photo editor, then leaves a sub-screen, then returns to Discover, and only then leaves Olora.
- Never use the system pop-ups. `O.sure(question, actionLabel, run)` shows a sheet: the action is named on its button, Cancel is selected first, and Escape, Back or a tap outside cancel.
- Getting started (age and terms, username, phone number) shares one frame with a progress line; the old step slides out as the new one arrives (`showStep` in `web/app.js`). With reduced motion nothing slides.
- On phones and touch screens every control is at least 44px tall. Text meets WCAG AA contrast in light and dark. `apps/api/tests/e2e/audit.mjs` measures both on the screens the polish journey visits (not staff tools, not every state).
