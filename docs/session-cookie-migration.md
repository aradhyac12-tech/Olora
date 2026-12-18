# Browser session migration: bearer token in localStorage → HttpOnly cookie

## Status (2026-12-09 addendum)
New real-browser test `cookiesplit` (`apps/api/tests/e2e/cookiesplit.e2e.mjs`): https, same-site split hosts (`app.olora.localhost` / `api.olora.localhost`), website built with `scripts/build-web.mjs` (`API_BASE_URL`, `WEB_SESSION_COOKIE=1`), API `SESSION_COOKIE=on`. PASSED locally: cookie host-only/HttpOnly/Secure/SameSite=Lax, not sent to the website host, no token in web storage, missing/wrong/truncated CSRF and unlisted or absent Origin refused (403), CORS not widened, cross-site page cannot read a response, reload, second tab, sign-out kills the session server-side, logout-everywhere ends another browser's session. NOT TESTED: real DNS/CA, Google sign-in, passkeys on a real domain, Safari/Firefox, Android Keystore. `render.yaml` has a staging service with `SESSION_COOKIE=on`; production stays `off`. Android keeps bearer auth. `only` is not enabled.

## Status (2026-12-04, earlier)
**Code written and tested locally; NOT ACTIVE anywhere.** Both switches default off. It does nothing until the hosting change below is done and both switches are turned on in a staging run.
- Server (`apps/api/src/server/sessionCookie.ts`, `app.ts`): `SESSION_COOKIE=off|on|only`. `on`: sign-in routes also set `__Host-olora_session` (HttpOnly, Secure, SameSite=Lax, host-only) for listed *website* origins and return a `csrf` value; the token is still returned (transition). `only`: website origins get no token. Native origins (`capacitor://localhost`, `https://localhost`) never get a cookie and keep the bearer token. A bearer header always wins. A cookie session may read freely, but any change needs a listed origin AND `X-CSRF` equal to a value derived from the session token (SHA-256, one way). `GET /v1/auth/csrf` gives it to a tab that lacks it. Logout and logout-all clear the cookie. Credentialed CORS only for website origins.
- Web client (`web/app.js`): `WEB_SESSION_COOKIE=1` at build time sets `cookieSession`. Then `credentials: include`, no token saved in `localStorage` (only a marker), the CSRF value in `sessionStorage`. It falls back to the token path if the server sends no `csrf`.
- Tests run: 7 unit tests (`sessionCookie.test.ts`: origins, headers, CSRF refusals, bearer unaffected, logout clears) and a real-Chromium journey (`cookie.e2e.mjs`: no token in any storage, cookie HttpOnly/Secure/Lax, survives reload, second tab, forged change without CSRF refused with 403, sign-out clears) on one origin.
- NOT TESTED: a real cross-origin same-site setup (`heyolora.com` → `api.heyolora.com`), Google OAuth and passkeys over cookies in staging, Safari/Firefox cookie behaviour, Android Keystore storage.

### Turn-on order (owner)
1. Create `api.heyolora.com` (Render custom domain), set `API_BASE_URL` for the web build to it.
2. Staging: API `SESSION_COOKIE=on`, web build `WEB_SESSION_COOKIE=1`; sign in, reload, second tab, Google, passkey, sign out everywhere.
3. Production the same way. Only after a week with no sign-in problems set `SESSION_COOKIE=only`.
4. Turn the two switches on together; a web build with `WEB_SESSION_COOKIE=1` against an API with the switch off fails CORS (credentials), and the reverse is harmless.

### Android (still open)
The Android app keeps a bearer token in WebView `localStorage`. Moving it to Keystore-backed storage needs a small native plugin and a device build: NOT IMPLEMENTED (no Android SDK here).

---
Original plan, kept for reference. Earlier status line: **NOT STARTED in code.** Today the web app keeps the session token in `localStorage` (`wcim.session`), so any script injection on the page could read it. Mitigations that exist: CSP `script-src 'self'` with no inline script, `esc()` on rendered values, and an adversarial e2e (`xss`) that found no execution. That reduces the risk; it does not remove it.

## Why it cannot be switched on from code alone
The web app is on `heyolora.com` (Vercel) and the API on `olora-api.onrender.com` (Render): different sites. A `SameSite=Lax/Strict` cookie set by the API would not be sent by the browser on the app's requests, and `SameSite=None` would reopen cross-site request risk. The first step is outside the repository.

## Required hosting change (pick one; neither has been done)
1. **Same-site API host (recommended):** point `api.heyolora.com` (CNAME to the Render service), add it as a custom domain on Render, set `API_BASE_URL=https://api.heyolora.com` for the web build, and `CORS_ORIGINS=https://heyolora.com`. Cookie: `Domain=heyolora.com` is not needed; use a host-only cookie on `api.heyolora.com` with `SameSite=Lax; Secure; HttpOnly; Path=/`.
2. **Same-origin proxy:** Vercel rewrite `/v1/*` → the Render service, so the browser only talks to `heyolora.com`. Simplest cookie story, but adds a hop and Vercel function/bandwidth limits.

## Staged rollout (each step ships and is verified before the next)
1. **Server accepts both** the existing `Authorization: Bearer` and a new `__Host-` / `__Secure-` session cookie. New `POST /v1/auth/session` variants set the cookie *and* still return the token for existing clients. Cookie requests require: exact `Origin` match against `CORS_ORIGINS`, a CSRF token (double-submit or header `X-CSRF` tied to the session), `Vary: Origin`, credentialed CORS only for listed origins.
2. **Staging** validates the browser path with real domains: sign-in, Google OAuth callback, passkey, sign-out, sign-out-everywhere, session expiry, revocation.
3. **Web client switches** to cookies (`credentials: 'include'`), stops storing the token, and sends the CSRF header.
4. **Android** keeps the bearer path but stores it in Android Keystore-backed encrypted storage (a small native plugin; `localStorage` in the WebView is not acceptable for a long-lived token). iOS, if added later, needs Keychain.
5. Only after step 4 is verified on devices: stop returning the token to browser clients.

## Tests to add when implemented
Cross-origin request with cookie but wrong `Origin` is refused; missing CSRF header refused; cookie cleared on sign-out and on revoke-all; expired session; OAuth callback sets the cookie once; passkey ceremony works with and without the cookie.

## What I did NOT do
No cookie code, no Keystore plugin, no DNS or hosting change. Do not deploy anything described here without a staging run.
