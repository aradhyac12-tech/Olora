# olora — setup guide (Supabase, Google sign-in, API server, Android app)

What you end up with: Supabase project **Olora** (database + Google sign-in) -> API on Render (free) -> Android app (Capacitor APK) that talks to the API.
Nothing in this guide has been run end to end yet; section 6 is how to check each step.

## 0. Values you will need
| Name | Value |
|---|---|
| Supabase project ref | `reazimolvvcatpirqqsk` (region ap-northeast-1) |
| Supabase URL | `https://reazimolvvcatpirqqsk.supabase.co` |
| Supabase publishable key (public) | `sb_publishable_gKW4JAYDrlUc-h7_nh4WOA_Xuuphptw` |
| Google redirect URI (for Google Cloud) | `https://reazimolvvcatpirqqsk.supabase.co/auth/v1/callback` |
| App deep link (for Supabase) | `olora://auth/callback` |
| App name / URL scheme | `olora` / `olora` |
Never put the `service_role` key or the database password in the app, the repo or `render.yaml`.

## 1. Supabase (project "Olora")
Already done for you: migrations 0001-0004 are applied and migration 0005 turned on row-level security (no policies) on all 14 tables, so the public key cannot read or write them. If you ever recreate the project, run `database/migrations/0001..0004_*.sql` (not `*.down.sql`) in order, then `database/supabase/0005_enable_rls.sql`, in the SQL editor.

Dashboard steps (Authentication menu):
1. **Providers -> Google**: switch on, paste the Client ID and Client Secret from section 2, Save.
2. **URL Configuration**:
   - **Redirect URLs** -> add `olora://auth/callback` (exactly). If this is missing, Google sign-in ends on the Site URL instead of the app.
   - **Site URL** -> your API address once you have it (section 3), e.g. `https://olora-api.onrender.com`. Do not leave another app's site here.
3. Leave "Confirm email" settings alone: email+password accounts use olora's own API, not Supabase Auth.

## 2. Google Cloud Console (Google sign-in)
1. https://console.cloud.google.com -> create or pick a project named **olora**.
2. **APIs & Services -> OAuth consent screen** (Google Auth platform -> Branding): App name **olora**, your support email, upload the logo (`web/icon-512.png`), developer email. Scopes: `openid`, `email`, `profile` only.
3. **Audience**: while status is *Testing* only listed test users can sign in. Add your Google accounts as test users, or click **Publish app** (basic scopes need no Google review).
4. **Clients -> Create client -> Web application**, name `olora`.
   - Authorized JavaScript origins: leave empty.
   - Authorized redirect URIs: `https://reazimolvvcatpirqqsk.supabase.co/auth/v1/callback`
5. Copy the Client ID and Client Secret into Supabase (section 1, step 1).
The Google screen shows the name and logo from step 2; that is why a separate project matters.

## 3. API server on Render (free)
1. Push this folder to a GitHub repo.
2. Render -> **New -> Blueprint** -> pick the repo. It reads `render.yaml`.
3. When asked, set **DATABASE_URL** to the Supabase **Session pooler** string: Supabase -> **Connect** -> *Session pooler*. It looks like `postgresql://postgres.reazimolvvcatpirqqsk:<PASSWORD>@<pooler-host>:5432/postgres`. Replace `<PASSWORD>` with your database password (URL-encode special characters; reset it under Project Settings -> Database if forgotten). Use the pooler, not the direct `db.<ref>.supabase.co` host (direct needs IPv6, which Render lacks).
4. Deploy. Check `https://<service>.onrender.com/healthz` -> `{"status":"ok"}` (liveness only; does NOT test the database), then **`/readyz`** -> `{"status":"ok"}`. If `/readyz` returns 503 the JSON `reason` says why (see section 7). Render Logs show one `db.probe.ok` / `db.probe.failed` line at boot with a hint.
5. Put that URL in Supabase **Site URL** (section 1).
Free plan: sleeps after ~15 min idle, first request then takes about a minute. Paid plan removes this.
Env already set by `render.yaml`: NODE_VERSION 22, API_HOST 0.0.0.0, API_PORT 10000, TRUST_PROXY true, CORS_ORIGINS `https://localhost`, SUPABASE_URL, SUPABASE_ANON_KEY. If SUPABASE_URL/KEY are missing the server answers Google sign-in with 503 OAUTH_DISABLED.

## 4. Android app (APK builder)
In the builder set:
- **App name**: `olora` (the launcher name comes from here, not from the repo)
- **URL scheme / deep link**: `olora`. The project asks the builder for it with `plugins.OloraLinks.urlScheme` in `capacitor.config.json`. Keep that key: the builder otherwise registers only names taken from the app ID, and overwrites `android-expected-schemes.txt`.
- **Icon**: if the APK shows a default icon upload `assets/icon-only.png`
- **Server address**: there is no server setting inside the app anymore. It is baked in at build time and defaults to `https://olora-api.onrender.com` (the service name in `render.yaml`). If Render gives your service a different URL, set the builder env `API_BASE_URL=<that https URL>` (https origin, no path, no trailing slash) and rebuild. `SUPABASE_URL` / `SUPABASE_ANON_KEY` default to the olora project.
- Build command `npm run build`, web output `dist` (already how the repo is set up).
- **Node**: 22 or newer. `package.json` keeps every Capacitor package on version 8. Capacitor 9 needs Node 24, so move all of them together if you upgrade.
Rebuild and reinstall after every change to these fields. They are baked in at build time.
CORS: `render.yaml` already allows the WebView origins `https://localhost`, `http://localhost` and `capacitor://localhost`. If the app still cannot reach the server, test `<url>/healthz` in the phone browser: ok => origin/CORS problem, otherwise the server is down or asleep (check Render Logs).

## 5. Environment variable reference (API)
`DATABASE_URL` (required) · `DATABASE_SSL` (`auto` default | `disable` | `no-verify` | `verify`; render.yaml sets `no-verify`) · `API_PORT` (3000) · `API_HOST` (127.0.0.1; 0.0.0.0 on a host) · `LOG_LEVEL` (info) · `CORS_ORIGINS` (exact origins, never `*`) · `TRUST_PROXY` (true only behind a proxy) · `SUPABASE_URL` + `SUPABASE_ANON_KEY` (together, enables Google sign-in). Local run: `cp .env.example .env`, `npm ci`, `npm start`.

## 6. Check it step by step
1. `curl https://<service>/healthz` -> ok.
2. Register in the app with email+password, sign out, sign in. (Proves API + database.)
3. Deep link: phone connected, `adb shell am start -a android.intent.action.VIEW -d "olora://auth/callback"`. The app should open. If nothing opens, the APK manifest does not register `olora` (fix the builder's scheme field, rebuild).
4. Google sign-in: tap Continue with Google -> Google screen says **olora** -> account -> returns to the app, signed in.

## 7. Troubleshooting
| Symptom | Cause / fix |
|---|---|
| Every email/Google sign-in shows "Server error." but `/healthz` is ok | The API cannot use its database. Open `<service>/readyz`: `reason` = `tls` -> set `DATABASE_SSL=no-verify`; `auth` -> wrong DB password (URL-encode special characters) or pooler user not `postgres.<project-ref>`; `unreachable` -> you used the direct `db.<ref>.supabase.co` host, use the Session pooler; `timeout` -> wrong host/port or project paused; `schema` -> apply the migrations in `docs/database-setup.md` (this build needs 0011); `database` -> URL must end in `/postgres`. Same info in Render Logs (`db.probe.failed`, `errCode`, `hint`). |
| Ends on a website instead of the app | `olora://auth/callback` missing from Supabase Redirect URLs, or Site URL points elsewhere |
| Google screen shows another app's name | Wrong Supabase project baked in, or Google consent screen name not set |
| Google `redirect_uri_mismatch` | Redirect URI in Google Cloud differs from `https://reazimolvvcatpirqqsk.supabase.co/auth/v1/callback` |
| Google "access blocked / app not verified" | Consent screen still in Testing: add yourself as test user or publish |
| API returns 503 OAUTH_DISABLED | SUPABASE_URL / SUPABASE_ANON_KEY not set on the server |
| "Cannot reach the server" in the app | Render URL differs from the baked-in one (set `API_BASE_URL`, rebuild), service asleep (wait a minute), service crashed (Render Logs), or CORS origin missing |
| 429 RATE_LIMITED on login | 10/min/IP limit; behind a proxy make sure TRUST_PROXY=true |
| Build fails "npm ci can only install packages when package.json and package-lock.json are in sync" | `package-lock.json` lacks the @capacitor packages. `render.yaml` now uses `npm install --include=dev`. Permanent fix: run `npm install` on your computer, commit the updated `package-lock.json`, then `npm ci` works (and CI too) |
| Deploy crashes "Cannot find package pg" | Build command must include dev dependencies (`--include=dev`) |
| Old launcher name in the APK | Builder App name field is not `olora`; rebuild |
| Deep link does nothing | Builder scheme is not `olora` (check with the adb command above) |


## Existing database: apply the Olora trust visibility migration

Before deploying this build, open Supabase → SQL Editor and run the contents of `database/migrations/0010_trust_visibility.sql` once. This adds the opt-in `show_trust_count` column and consent type used by the new Profile settings. It also removes legacy Instagram verification rows from profile identities. It does not drop the legacy OAuth table or historical migration schema. Do not rerun it after it has succeeded (`ADD COLUMN` is intentionally migration-once, not idempotent).


## Existing database: Slice 5.3 (Trust Center and growth)

Slice 5.2 (secure sessions and CSRF) is not part of this build; treat it as a staging or closed-pilot build.

1. Back up the database.
2. Supabase SQL Editor: run `database/migrations/0011_trust_network.sql` **once**. It requires 0008 and 0010 to be applied already.
3. Run `database/supabase/0012_enable_rls_slice53.sql`. This also closes a Data API exposure of the trusted-relationship view that exists before this slice, so do not skip it.
4. Photo uploads: run `database/migrations/0013_avatar_uploads.sql` **once**, then `database/supabase/0014_enable_rls_avatars.sql`.
4b. Terms acceptance and notifications: run `database/migrations/0015_policy_and_inbox.sql` **once** (after 0013), then `database/supabase/0016_enable_rls_policy.sql`.
4c. Admin tools and contact numbers: run `database/migrations/0017_admin_contacts.sql` **once** (after 0015), then `database/supabase/0018_enable_rls_contacts.sql`.
    Sign-up asks everyone for a mobile number, India (+91) or Kyrgyzstan (+996) only for now; members who already have an account are asked once on their next launch. Numbers are not verified (no SMS is sent). To open another country, add it to `ACCEPTED` in `apps/api/src/admin/contacts.ts` and to `COUNTRIES` in `web/app.js`. Deploy the API and the web app together.
4d. Sign-in codes and passkeys: run `database/migrations/0019_account_security.sql` **once** (after 0017), then `database/supabase/0020_enable_rls_security.sql`. See "Email codes, password reset and passkeys" below.
4e. Telegram number confirmation: run `database/migrations/0025_telegram_links.sql` then `0026_telegram_links_unique.sql`, then **on Supabase** `database/supabase/0022_enable_rls_telegram.sql` (row security on, no access for the public roles). Set `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, redeploy, then register the webhook once (see `docs/env-vars.md`). Links last 30 minutes.
4f. Required steps after sign-in: run `database/migrations/0027_password_add_code.sql`. Members are then asked to confirm their email, confirm a mobile number and add a password, each only when that can be delivered (mail provider, text provider or Telegram bot). Set `REQUIRE_ACCOUNT_SETUP=false` to turn it off.
5. In Render set the variables in `docs/env-vars.md`. `render.yaml` defaults to no email and no identity review. For email: `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM`. Set `CONTACT_EMAIL` for the web build.
6. Deploy the API and check `/readyz` (it answers 503 with reason `schema` if 0011, 0013, 0015, 0017 or 0019 is missing), then build and deploy the web app / APK.
7. **Make yourself administrator.** On Render set `ADMIN_EMAILS=aradhyachavan.n@gmail.com` (comma-separated for more people) and redeploy, then sign in to Olora **with Google** using that address. Profile shows **Admin → Members and Reports**. An email-and-password account with a listed address is not promoted. Taking an address off the list does not remove the role: run `node scripts/grant-role.mjs revoke <email> admin`. A second administrator or moderator is still advised: appeals must be decided by someone other than the original decision maker (with one administrator, you can still unblock the member directly).
8. Check: you can upload a photo under Profile, Edit profile; Profile shows the Trust Center; with email configured a code arrives and verifies; Profile shows Admin for your account, and a member page shows their email and any number they added.

### Touch feedback (Android app)

`plugins/touch` is Olora's own small native plugin. The drag and orb effects (take hold, crossing a point of no return) were added to it, so **build a new APK** to feel them; an older one plays a plain tick instead. It plays Android's predefined haptic effects, which each phone maker tunes for its own motor. It is installed by `npm ci` and picked up by `npx cap sync`; nothing else is needed. It follows the phone's touch-feedback setting. An APK built before it existed keeps working and uses the Capacitor effects. A native change like this reaches phones only through a new APK, not through an over-the-air update.

### Passport chip (Android app)

`plugins/chip` needs a **new APK**. The country certificates come by themselves; see Admin → Verification → Passport chips.

### Over-the-air updates (Android app)

Once an APK built from this version is installed, **every Vercel deploy of the website reaches installed apps by itself**: the app checks `https://heyolora.com/ota/manifest.json` at start and when you return to it (at most every 30 minutes), downloads quietly, checks the SHA-256, and shows **New version ready · Restart** (otherwise it switches at the next fresh start). A version that fails to start is rolled back automatically and not tried again. Updates are self-hosted: nothing is sent to Capgo or any other service.

1. Push this code to GitHub so Vercel deploys it. No variable is needed: Vercel builds publish `dist/ota/`.
2. **Build one new APK** in APKForge and install it (the old app has no updater). It is the last manual install for web changes.
3. Optional: put the APK somewhere public (for example a GitHub release) and set `ANDROID_APK_URL` in Vercel. The website then shows **Download for Android**, and an app too old for an update offers it.

What an update can change: screens, styles, wording, logic. What still needs a new APK: native things (a new Capacitor plugin, permissions, icon, app name, package id). New plugins must be listed in `NEEDS` in `scripts/ota.mjs`; a test enforces it.

- The app takes the website's version only when the website was built **after** the app. If you build an APK from newer code than is deployed, it keeps its own until the next deploy.
- Undo a bad release by redeploying the earlier commit (or Vercel "Promote to Production" followed by a redeploy, so that it gets a new build time).
- Anyone who controls the website's deployment controls the app's screens. Protect the GitHub and Vercel accounts with two-factor sign-in. Updates travel over HTTPS with a checksum; they are not separately code-signed.
- To use another address set `OTA_URL` when building the APK; set it empty to build an app that never updates itself.
- `capacitor.config.json` is now part of the project. The APK builder's bundle id input still sets the Android package id.

### Sign-up, terms and complaints

- **Run 0015 before deploying the new API.** Without it nobody gets past the terms screen. Everyone, including existing members, is asked once to confirm they are 18 or older and accept the terms.
- **Email-and-password sign-up is off until you switch it on** (next section). Existing password accounts still sign in. With it off, Google sign-in must be configured or nobody can join.
- **Grievance officer.** Set `GRIEVANCE_OFFICER_NAME` and `CONTACT_EMAIL` in the Vercel build to publish the section on the terms and privacy pages. It promises acknowledgement within 24 hours and resolution within seven days, so set it only when someone watches that address.

None of these steps has been run against the live project by this build.

### Email codes, password reset and passkeys

1. Run 0019 and then 0020 (above) **before** deploying the new API.
2. **Email** (needed for codes and "Forgot password?"): create a Resend account, verify your domain there, then set on Render `MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM` (for example `Olora <hello@heyolora.com>`). Configuring email also makes a confirmed email required for name search, invitations, off-network requests and communities (`REQUIRE_VERIFIED_CONTACT`); older accounts confirm once in the Trust Center. The Resend connection has only been tested with a stand-in, never against Resend itself: sign up once yourself and check the code arrives.
3. **Open email sign-up** (optional, after step 2 works): `PASSWORD_SIGNUP=true` on Render and in the Vercel build.
4. **Passkeys on the website:** `WEBAUTHN_RP_ID=heyolora.com` on Render (already in `render.yaml`; add it by hand if the service was not created from the file). If people also reach the site on `www.`, list both in `WEBAUTHN_ORIGINS`.
5. **Passkeys in the Android app:** nothing to set. The signing key's fingerprint is in `android-signing.json`; the website publishes it at `https://heyolora.com/.well-known/assetlinks.json` and the API accepts it. If the app is ever signed with another key (APKForge prints it as "V2 Signer: certificate SHA-256 digest"), add that value to the file. `ANDROID_CERT_SHA256` can add more keys without a code change, but then it must be set in both Render and Vercel.

A password reset signs out every device and removes the account's passkeys, so someone who got in cannot stay in. A Google-only account has no password to reset and is told to use Google.

### Speed and touch feedback

- The website now opens from files and data kept on the device. A visitor sees a new release on the launch after the one that downloads it. If offline launch causes trouble, set `OFFLINE=false` in the Vercel build and redeploy.
- Haptics are always on and follow the phone's own vibration settings. Android uses `@capacitor/haptics`: **rebuild and reinstall the APK**, and check that it vibrates on a real phone. iPhone browsers do not support web vibration.
- The free Render server still sleeps when idle. Saved content appears at once, but actions wait until it wakes.
