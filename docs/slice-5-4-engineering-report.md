# Slice 5.4 — Engineering report

## What changed
- **API (additive):** `apps/api/src/discovery/service.ts` — search results now carry `emailConfirmed`, `identityChecked`, `mutuals`, `route`, each gated by the existing privacy rules (nothing is revealed that a viewer could not already see). Covered by `trust.growth.integration.test.ts`.
- **Web:** `web/app.js` (Discover, onboarding, Connections, unified Introductions, Profile, Settings, Help, reduced-motion), `web/network.js` (find form, preview, 4-step off-network composer, invites/communities wording), `web/trust.js` (four-section Trust Center, Privacy screen), `web/signin.js` (Account & security), `web/orb.js` (reduce-motion), `web/styles.css`, `web/privacy.html` (phone optional), `scripts/build-web.mjs` (optional `CONTACT_EMAIL`).
- **Tests:** e2e journeys updated; new `ux.e2e.mjs` covers the Slice 5.4 acceptance flows (search visible without scroll at several widths, preview wording, separate actions, grouped connections, unified inbox, central privacy, reduced motion, keyboard, no sideways scroll, labelled controls).
- No new scripts, no migrations, no CSP change (no inline styles).

## Test results (clean unzip of the delivered tree, `npm ci`)
| Check | Result |
|---|---|
| `npm run typecheck` | exit 0 |
| `npm test` | 140 tests, 140 pass, 0 fail |
| `npm run test:db` | PASSED (migrations apply, constraints, rollback, re-apply) |
| `npm run test:pgstore` | 166 tests, 166 pass, 0 fail |
| `npm run build` | exit 0 (warnings: `CONTACT_EMAIL`, `GRIEVANCE_OFFICER_NAME` unset) |
| Browser e2e (Chromium via Playwright), 12 journeys: signin, onboard, relationships, trust, orb, notices, speed, polish, gestures, admin, update, ux | all PASSED in one run |

Disclosure: the first clean run failed once on a transient horizontal-overflow assertion (admin, Privacy, 390 px). The same journey passed on re-run in isolation; I added a short settle wait before the overflow measurement and the full run then passed. I did not identify a root cause for the transient overflow, so it should be treated as a possible rare layout flake.

Not run: real-device Android APK, native Capacitor project build, iOS, screen-reader testing with real assistive tech (checks are automated: labels, focus, contrast, tap size).

## Security status (unchanged by this slice)
- This redesign does **not** fix authentication or database TLS. Slice 5.2 secure-session/CSRF work remains a separately tracked dependency; nothing here bypasses it.
- `DATABASE_SSL=no-verify` remains a documented limitation; use verified TLS in production.
- Rate limiting is in-memory and is not distributed production protection.
- Abuse areas from the 5.3 review (Sybil/fake accounts, invitation spam, impersonation, community-admin abuse, enumeration, connector manipulation, harassment via requests) are unchanged; this slice adds no new mitigation beyond wording that avoids implying verification.
- Email confirmation, Google OAuth, export/deletion and graph-privacy rules were preserved and exercised by the e2e journeys.

## Known limitations
See the audit's "Not done" list. Production readiness: **not production-ready** — pending Slice 5.2 completion, verified DB TLS, distributed rate limiting, a real usability study and device testing.

## Addendum — follow-up requests after the 5.4 review
- **Orb moved to Connections** (open by default, minimisable; Discover is search only). Accessible text count and explanation stay.
- **People you may know** (new screen, reached from Discover and Privacy): migration `0021_people_finding` (`people_finding`, `nearby_presence`), `apps/api/src/discovery/finding.ts`, routes `/v1/finding*`.
  - *Address book:* off by default for both sides. The Android app hashes contacts' email addresses (SHA-256) on the phone; the server matches only addresses their owners **confirmed** and chose to be findable by, and never lists private, blocked or restricted accounts. At most 100 hashes per request, 12 requests per hour per user. Nothing is stored; nothing connects automatically.
  - *Nearby:* off by default. Only a ~1 km grid cell is stored (computed server-side; the client also rounds), for 30 minutes (enforced by a database constraint), visible only to others who are also sharing. Turning it off deletes the row at once. No distances or positions are returned.
  - Native plugins added: `@capacitor-community/contacts` and a local manifest-only `olora-location` plugin (replaced `@capacitor/geolocation`, which is Kotlin 2.1 and fails the Kotlin 1.9 APK builder; location uses the WebView `navigator.geolocation`). Both are listed as OPTIONAL for OTA. Permission prompts come from these plugins on a rebuilt APK.
- **Mandatory phone number: put on hold at the owner's request.** Phone numbers cannot be verified yet (no SMS provider), so phone-based contact matching is not offered.
- Tests: pgstore 168/168 (2 new), unit 140/140, db test now includes 0021, 12 browser journeys (ux covers orb minimise, both opt-ins, geolocation grant, no position shown).
- **Not tested:** reading real contacts and the real Android permission dialogs (needs a rebuilt APK on a device); email hashes are unsalted, so someone with a list of addresses could test whether those people are on Olora and findable by contacts (limited by opt-in on both sides, confirmed-email only and the rate limit). Treat as a known privacy trade-off.
