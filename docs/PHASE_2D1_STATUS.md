# Phase 2D.1 closeout status (honest)

Verdict: **NOT READY FOR PUBLIC RELEASE.** Staging only, after the owner actions below.

## FIXED AND VERIFIED
- Four tabs, singular "Introduction" label, Connections as the discovery hub (nav e2e).
- Automated accessibility-tree checks on Home, Connections, Find people, Introduction, Profile: one `main`, named `nav`, one visible `h1`, every control named, every field labelled, canvas named, no invisible focusable element (nav e2e). Keyboard: Tab order, Enter, Space, Shift+Tab, visible focus ring. 200% text at 320px: no sideways scroll.
- Orb measurements, headless software-rendered Chromium on this server (RELATIVE numbers only, not a phone). Run with `E2E_ONLY=orbbench`:
  | connections | drawn | text list | fps | CPU of one core | heap MB |
  |---|---|---|---|---|---|
  | 0 | 0 | 0 | 60 | 18% | 5 |
  | 1 | 1 | 1 | 60 | 22% | 6 |
  | 10 | 10 | 10 | 60 | 35% | 7-12 |
  | 50 | 48 | 50 | 60 | 36-42% | 5-7 |
  | 100 | 48 | 100 | 60 | 37-40% | 5-7 |
  | 500 | 48 | 500 | 60 | 35-38% | 6-8 |
  The picture is deliberately limited to 48 people; the text list shows every person (500 of 500). CPU run-to-run noise is large (an earlier run read 65-71% at 50-100), so no CPU improvement is claimed.
- Orb DOM writes: the orb used to write two attributes on the canvas every frame (about 120 writes per second, one a JSON string of all positions). They are now written only when the browser tests set `window.__OLORA_PROBE`. Measured: 120/s before, 0/s in normal use. Test observability is unchanged (the test harness sets the flag).
- Legal gate: a production web build (Vercel production or `REQUIRE_LEGAL=1`) fails without `CONTACT_EMAIL` and `GRIEVANCE_OFFICER_NAME`; verified by running the build four ways (blocked, blocked, passes, override with a warning).
- Database TLS code path: `DATABASE_SSL=verify` plus optional `DATABASE_CA_CERT`. Tested against a throwaway local TLS Postgres: right CA connects, wrong CA refused, no CA refused, no-verify still works (4/4).

## IMPLEMENTED BUT NOT VERIFIED
- Verified TLS to Supabase: code is ready; no connection to your Supabase was possible from here.

## NOT IMPLEMENTED
- Cookie sessions (HttpOnly) and Android Keystore token storage. Server and web code for cookie sessions is written and tested locally (unit + Chromium) but OFF by default and not active anywhere: it needs the same-site API host and a staging run (see `session-cookie-migration.md`). Until then the browser still keeps the bearer token in localStorage, readable by JavaScript. Android Keystore: NOT IMPLEMENTED. Still a production blocker.

## BLOCKED BY ENVIRONMENT
- TalkBack and desktop screen-reader testing: NOT TESTED (no device or screen reader here; the automated tree checks above are not a substitute).
- Native Android build: not built. This server has Java and Gradle but no Android SDK, and the Android project is built externally. Not tested on a device.
- iOS: NOT TESTED (needs macOS and Xcode).
- Live Supabase RLS: NOT VERIFIED. The Supabase connection available to me points at a different project; `database/audit-live-rls.sql` must be run by you.

## REQUIRES OWNER ACTION
1. Set `CONTACT_EMAIL` and `GRIEVANCE_OFFICER_NAME` in Vercel BEFORE the next production deploy, or the build will now fail by design.
2. Apply `database/apply-0031-0035.sql` to the live database; redeploy the API.
3. Provide Supabase's CA, set `DATABASE_CA_CERT` and `DATABASE_SSL=verify` on staging first (docs/tls-rollout.md).
4. Run the RLS audit SQL; rotate the secrets in docs/secret-rotation-checklist.md.
5. Create a same-site API host to unblock cookie sessions.

## PRODUCTION BLOCKERS
Bearer token readable by JavaScript; unverified database TLS; live RLS unverified; no device or screen-reader testing.
