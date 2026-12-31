# XSS sink inventory (web/)

Method: `grep` for `innerHTML`, `insertAdjacentHTML`, `outerHTML`, `document.write` (none of the last three exist), plus `scripts/audit-html-sinks.mjs` (235 static candidates, mostly already-escaped locals; a scanner, not a proof). Runtime check: `apps/api/tests/e2e/xss.e2e.mjs` puts hostile text (`<img onerror>`, `<script>`, `javascript:` links, attribute breakouts, `<iframe srcdoc>`, `<style>`) into name, headline, location and note, and checks that nothing runs and no markup appears on every screen that shows them. It passed earlier in this session; it was not re-run after the feedback menu was added.

| Sink | What goes in | Status |
|---|---|---|
| app.js:77 confirm sheet | `esc(question)`, `esc(action)` | static text escaped; PASS by review |
| app.js:308 root render | assembled markup; every person-controlled value passes `esc()` | covered by xss e2e |
| app.js:948 username hint | `unameHint()` built from fixed strings and the typed username, escaped | PASS by review |
| app.js:1359 crop dialog | fixed markup | PASS |
| app.js:1408 button spinner | fixed label | PASS |
| gestures.js:61 | fixed `<span>` | PASS |
| orb.js:110, 387-388 | fixed markup; info panel from computed numbers | PASS by review |
| signin.js:222 | digit boxes from digits only | PASS by review |
| discover.js feedback menu (new) | `esc(p.username)`, `esc(reason kind)` | PASS by review; e2e not re-run |

Not proven: every one of the 235 scanner candidates was not hand-triaged. CSP forbids inline scripts, which limits the damage of a miss. NOT TESTED on a real device.
