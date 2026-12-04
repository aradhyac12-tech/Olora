# Release security plan (Slice 5.7)

Status: **planned, not implemented.** These three items change how people stay signed in and how the API reaches the database. They need a staging environment and integration tests that exist only after the change, so they were inspected and written down, not switched on. None of them is claimed complete.

## 1. Cookie sessions instead of a bearer token in `localStorage`

Today the browser keeps the session token in `localStorage` and sends it as `Authorization: Bearer`. Any script that runs on the page can read it. The strict CSP (no inline script) limits that risk but does not remove it.

Target design:
- Sign-in sets `__Host-olora_session` with `Secure; HttpOnly; SameSite=Lax; Path=/`. The token value is the existing opaque session token (already stored hashed in `auth_sessions`), so server-side revocation, sign-out-everywhere and expiry keep working unchanged.
- **Cross-site problem to solve first.** The web app (`heyolora.com`, Vercel) and the API (`olora-api.onrender.com`, Render) are different sites. A `SameSite` cookie from the API is third-party for the web page and is blocked or partitioned by current browsers. Either put the API on a subdomain of the same registrable domain (for example `api.heyolora.com`) and use `Domain`-scoped cookies, or route `/v1` through the web host. This DNS/hosting change comes before any code.
- CSRF: with `SameSite=Lax` plus a required custom header (`X-Olora-Client: web`) on every state-changing request, and an `Origin` check against `CORS_ORIGINS`, cross-site forms cannot act. Add a per-session CSRF token only if the DNS change leaves the API on a different site.
- **Android (Capacitor)** serves the app from `https://localhost`, which is not the API's site, so cookies do not apply. Keep the bearer token there but move it from `localStorage` to the Android Keystore through a small local plugin, and keep one server code path that accepts either credential.
- Google OAuth and deep links: the redirect still ends in the app, which then asks the API to create the session; the only change is that the response sets the cookie (web) or returns the token (Android).
- Rollout: accept both credentials for one release, switch the web client, then stop returning the token to browsers.

Tests that must pass before this is called done: sign-in/out/sign-out-everywhere over cookies, CSRF refusal from a foreign origin, session expiry and revocation, Google redirect, passkey sign-in, Android bearer path, and the existing browser journeys.

## 2. Verified TLS to PostgreSQL

The code already supports it: `DATABASE_SSL=verify` checks the server certificate, and Node trusts extra authorities from `NODE_EXTRA_CA_CERTS` (see `apps/api/src/server/dbConfig.ts`). What is missing is the right CA and a staging check.

Steps:
1. In the Supabase dashboard, open the project's database settings and download the SSL root certificate for that project. Use the file Supabase provides for the **pooler** connection you actually use.
2. Store it on Render (a secret file) and set `NODE_EXTRA_CA_CERTS` to its path.
3. On a staging copy of the service set `DATABASE_SSL=verify` and confirm `/healthz` reports the database reachable, sign-in works and no `SELF_SIGNED_CERT_IN_CHAIN` appears in the logs.
4. Only then change production. Connection pooling and rate limits are untouched by this setting.

Until this is done production runs with `DATABASE_SSL=no-verify` (encrypted, certificate not checked).

## 3. Row-level security coverage

Every Olora table is reached only by the API, which connects as the table owner. Supabase also exposes tables to the browser through its Data API, so each sensitive table needs row security on, no policies, and no grants to `anon` and `authenticated`.

Applied so far (`database/supabase/`): 0005, 0007, 0009, 0012, 0014, 0016, 0018, 0020 and, new in this slice, **0022 for `telegram_links`**. `database/run-db-tests.sh` proves, for the files it covers, that `anon` has no privilege and row security is on.

To find any gap on the real project, run `database/supabase/audit_rls.sql` in the Supabase SQL editor. It lists every table in `public` that has row security off, or that `anon`, `authenticated` or `PUBLIC` can touch. The expected result is zero rows. Any row it returns needs a matching enable-RLS file before release. Not yet run against production.
