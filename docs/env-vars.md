# Environment variables

| Variable | Where | Meaning |
|---|---|---|
| `DATABASE_URL`, `DATABASE_SSL`, `API_HOST`, `API_PORT`, `LOG_LEVEL`, `CORS_ORIGINS`, `TRUST_PROXY` | API runtime | Database, listener, logging, CORS and trusted-proxy configuration. |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | API runtime / web build | Supabase Auth verification and client sign-in. Use the public/anon key, never the service-role key. |
| `API_BASE_URL` | Web build | HTTPS origin of the Olora API. |
| `APP_SCHEME` | API / native app | Native deep-link scheme (default `olora`) for introduction links. |
| `PASSWORD_SIGNUP` | API runtime and web build | `true` or `false`. Opens new email-and-password accounts. Unset: off in production and in the web build, on for a local API. The API enforces it; the web value only shows or hides the form. |
| `OFFLINE` | Web build | `true` (default) or `false`. Offline launch through a service worker. `false` also removes it from browsers that have it. Not used by the Android app, which already holds its files. |
| `CONTACT_EMAIL`, `GRIEVANCE_OFFICER_NAME` | Web build | Contact line on the legal pages; the grievance officer section appears only when both are set. |
| `NODE_ENV` | API runtime | Set `production` on the host. Production refuses `MAIL_PROVIDER=console`. |
| `MAIL_PROVIDER` | API runtime | `none` (default), `resend`, or `console` (local only: prints codes to stdout). With `none`, email verification and institutional-email affiliation answer `503 DELIVERY_UNAVAILABLE`. |
| `RESEND_API_KEY`, `EMAIL_FROM` (or older `MAIL_FROM`) | API runtime | Required when `MAIL_PROVIDER=resend`. `EMAIL_FROM` looks like `Olora <hello@heyolora.com>`. The sender domain must be verified with Resend. Keep the key secret and server-side only. |
| `APP_BASE_URL` | API runtime | `https://heyolora.com` (https, no path). Unset falls back to https://heyolora.com; a malformed value stops startup. Used for email buttons only. See `docs/EMAIL.md`. |
| `WEBAUTHN_RP_ID` | API runtime | The domain passkeys belong to, e.g. `heyolora.com`. Unset: passkeys are off. Changing it later makes every saved passkey unusable. |
| `WEBAUTHN_ORIGINS` | API runtime | Optional, comma separated. Default `https://<WEBAUTHN_RP_ID>`. Every address must be on that domain. |
| `ANDROID_CERT_SHA256` | API runtime and web build | Optional: extra APK signing keys for passkeys. The normal one is in `android-signing.json`. |
| `TEXT_PROVIDER` | API runtime | How phone codes are sent: `none` (default: phone confirmation is off and the API says so), `whatsapp`, `webhook`, or `console` (local development only; refused in production). |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_TEMPLATE`, `WHATSAPP_LANG` | API runtime | For `TEXT_PROVIDER=whatsapp` (Meta WhatsApp Cloud API). The token and phone number id come from a WhatsApp Business account. The template must be an approved **authentication** template with one `{{1}}` for the code and a copy-code button; defaults `olora_code` and `en`. |
| `TEXT_WEBHOOK_URL`, `TEXT_WEBHOOK_TOKEN` | API runtime | For `TEXT_PROVIDER=webhook`: Olora POSTs `{"to","code","text"}` as JSON with `Authorization: Bearer <token>` to this https URL. Point it at a relay you run, or at an Android phone running an SMS-gateway app, to send from your own SIM. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | API runtime | Free phone confirmation through a Telegram bot. Create the bot with @BotFather; username without `@`; secret is 16+ characters of letters, digits, `_` or `-`. Register the webhook once: `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<api-host>/v1/telegram/webhook&secret_token=<SECRET>&allowed_updates=["message"]`. All three must be set, otherwise the feature is off. Needs migration 0025. |
| `EVIDENCE_ENCRYPTION_KEY` | API runtime | 32 random bytes, base64. Encrypts identity-verification data at rest (AES-256-GCM) Keep it secret and never regenerate it. (Not for universities: that feature was removed.) Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. A server secret: Render only. **Losing it makes stored evidence unreadable; rotation is now built (see `EVIDENCE_ENCRYPTION_KEYS`). Needs migration 0038. |
| `EVIDENCE_ENCRYPTION_KEYS` | API runtime | Versioned keyring `"2:<b64>,1:<b64>"` (first = current, each 32 random bytes). Supersedes the single key; `EVIDENCE_ENCRYPTION_KEY` is still read as version 1. Rotation: add a new first entry, deploy, let the rotation job re-encrypt, retire the old key only at 0 remaining. Not KMS. |
| `CONTACT_MATCH_KEYS` | API runtime | Secret keys for contact-matching tokens, `"2:<base64url>,1:<older>"`: version, colon, at least 32 random bytes as base64url. The first key signs new tokens; later ones are accepted only while a rotation runs (see docs/contact-matching-security.md). **Required in production**: without it, finding people through contacts is switched off (503). Generate with `node -e "console.log('1:'+require('crypto').randomBytes(32).toString('base64url'))"`. A server secret: Render only, never in the repo, the web build or chat. |
| `RESEND_WEBHOOK_SECRET` | API runtime | Optional. Signing secret (`whsec_…`) of the Resend webhook that reports bounces and complaints to `/v1/email/events`. Unset = that address does not exist. |
| `FCM_SERVICE_ACCOUNT_JSON`, `PUSH_ENABLED` | API runtime | Phone push through Firebase Cloud Messaging. The value is the whole service-account JSON (or that JSON in base64). A server secret: set it only in Render, never commit it, never paste it in chat. Unset or unusable = no push; the app still shows updates while it is open. `PUSH_ENABLED=false` switches it off. |
| `AUTO_VERIFY` | API runtime | `on` (default), `chip` or `off`. May software confirm a document by itself when nothing is in doubt? `chip` = only after reading a genuine passport chip; `off` = a reviewer always decides. See `docs/TRUST_CHECKS.md`. |
| `PHOTO_CHECKS` | API runtime | `true` (default) or `false`. Off = no photo, age or document checks and no picture worker. Document checks also need `EVIDENCE_ENCRYPTION_KEY` **and** `IDV_FINGERPRINT_KEY` (hex, 32 bytes or more: one document confirms one account, and the two readings of a birth date are compared). Without either one the document check is not offered. The start-up log says which is missing (`checks.documents_off`), never its value. Never replace a key that was used before. |
| `CHIP_UPDATES` | Optional. `false` stops the server from fetching the official passport certificate lists by itself. |  |
| `IDENTITY_MANUAL_REVIEW` | API runtime | `false` (default) or `true`. Enable only when trained reviewers and a written procedure exist (see `identity-and-trust.md`). |
| `ADMIN_EMAILS` | API runtime | Google addresses that become administrators, comma separated. Only a Google sign-in is promoted; removing an address does not revoke (use `scripts/grant-role.mjs`). |
| `REQUIRE_VERIFIED_CONTACT` | API runtime | `true`/`false`. Unset: true exactly when a mail provider is configured. Gates name search, invitations, off-network requests and community joining. |
| `REQUIRE_ACCOUNT_SETUP` | API runtime | `true` (default) / `false`. After sign-in, members must confirm their email, confirm a mobile number and add a password. Each step is required only when this server can deliver it: the email and password steps need `MAIL_PROVIDER`, the number needs `TEXT_PROVIDER` or the Telegram bot. With no provider nothing is required, so nobody is locked out. Needs migration 0027. |
| `CONTACT_EMAIL` | Web build | Address shown on the privacy and data-deletion pages. The build warns if unset; set it before real users. |
| `E2E_PORT`, `E2E_SHOTS` | `npm run test:e2e` | Test server port and screenshot folder. |

CORS allows `GET,POST,PUT,PATCH,DELETE,OPTIONS`.

## Retired Instagram settings
Remove `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_CONFIG_ID` and `INSTAGRAM_REDIRECT_URI` from Render. The product no longer offers Instagram OAuth verification. `PUBLIC_APP_URL` is not required for the current flow.

Invalid values stop the API at start-up with the variable name; values are never printed.

Scripts: `node scripts/grant-role.mjs` reads `DATABASE_URL` and `DATABASE_SSL` the same way the API does.

**Web build only (Vercel):** `ANDROID_APK_URL` (https link offered as "Download for Android"), `OTA_URL` (default `https://heyolora.com/ota/manifest.json`; empty disables app updates), `OTA_PUBLISH=true` (publish updates from a host other than Vercel).

## App uploads (administrators)
| Variable | Where | Meaning |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | API runtime only | Lets the API create one-time upload links in Supabase Storage so an administrator can upload the Android app file from Admin > App updates. Keep it secret; never in the web build. Absent = uploading is off. |
| `APK_BUCKET` | API runtime | Storage bucket for app files. Default `apk`. Made public-read on first upload. |
| `PUSH_NATIVE` | web build | `1` only after the APK is built with google-services.json (see docs/push-notifications.md). |

Apply `database/migrations/0030_app_releases.sql`, and on Supabase `database/supabase/0025_enable_rls_app_releases.sql`.
Not verified against a live Supabase project: the signed-upload request in `web/staff.js` follows the storage API's documented shape; try one upload and tell us if it is refused.

### Setting up `CONTACT_MATCH_KEYS` (production)
- **On Render:** `render.yaml` declares it with `generateValue: true`, so a long random secret is created for you the first time the service is deployed. Nothing to paste. A bare value (no colon) is treated as key version 1.
- **Elsewhere:** `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`, then set `CONTACT_MATCH_KEYS=1:<that value>`.
- **Rotation:** set `CONTACT_MATCH_KEYS=2:<new>,1:<old>`. New tokens use version 2; `maintain()` rebuilds them within minutes, then you can drop `1:<old>`.
- **Do not lose or replace the value without rotating:** a new unrelated key makes existing tokens unmatchable until they are rebuilt (about 5 minutes), it does not leak anything.
- Without a key in production, finding people through contacts is off and the API says so (503).

**Legal details gate (web build):** a production build (`VERCEL_ENV=production`, or `REQUIRE_LEGAL=1`) now fails unless `CONTACT_EMAIL` and `GRIEVANCE_OFFICER_NAME` are set. Preview builds only warn. `ALLOW_MISSING_LEGAL=1` overrides it deliberately and is logged. **Before your next production deploy, set both variables in Vercel or the deploy will fail.**

## Browser push (optional)
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (base64url, P-256) and `VAPID_SUBJECT` (`mailto:` or `https:` contact). Without all three, browser push is off and the app says so. Generate once with `node -e "const c=require('crypto').createECDH('prime256v1');c.generateKeys();console.log(c.getPublicKey('base64url'),c.getPrivateKey('base64url'))"`; store only in the host's secret store, never in the repo. Apply `database/apply-0036.sql` before deploying.

## Cookie sessions (optional, off by default)
`SESSION_COOKIE` on the API: `off` (default), `on` (cookie + token during transition) or `only` (websites get no token). `WEB_SESSION_COOKIE=1` at web build time. Needs the API on the same site as the web app; see `docs/session-cookie-migration.md` for the order. Never turn on only one side.

## Production classification (Phase 6, 2026-12-06)
Names only. Never commit values. "Required" = the service or build refuses to start, or a stated feature is off without it.

| Variable | Class | Notes |
|---|---|---|
| `DATABASE_URL` | Required (API) | Server-side only. |
| `DATABASE_SSL` | Required in production; production refuses anything but `verify` (unless `ALLOW_UNVERIFIED_DB_TLS=1`) | `verify` (required in production), `no-verify`, `disable` or `auto` (development only). A wrong choice shows as a TLS mismatch in the DB health check. |
| `DATABASE_CA_CERT` (PEM) or `NODE_EXTRA_CA_CERTS` (file path) | Conditional: only with `DATABASE_SSL=verify` | Pick one. The database's CA, public. The 4 TLS tests prove the verify path against a throwaway CA only, not against Supabase's CA. |
| `NODE_ENV=production` | Required (API) | Production refuses `MAIL_PROVIDER=console` and `TEXT_PROVIDER=console`. |
| `CORS_ORIGINS` | Optional | Olora's own origins are always allowed; add extra exact origins. `*` is refused. |
| `TRUST_PROXY` | Conditional: `true` behind a proxy | Rate limits key on the client address. |
| `API_HOST`, `API_PORT`, `LOG_LEVEL` | Optional | |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Conditional: Google sign-in via Supabase | Anon key only. |
| `SUPABASE_SERVICE_ROLE_KEY`, `APK_BUCKET` | Conditional: admin app uploads | API only, never in the web build. |
| `ADMIN_EMAILS` | Optional | Google addresses promoted to administrator. |
| `CONTACT_MATCH_KEYS` | Conditional: contact finding | Without it, finding people through contacts answers 503. |
| `MAIL_PROVIDER`, `RESEND_API_KEY`, `MAIL_FROM` | Conditional: email codes | With `none`, email verification answers 503. Needed for a normal sign-up flow. |
| `TEXT_PROVIDER` and its provider variables, `TELEGRAM_*` | Optional | Phone confirmation; off by default. |
| `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGINS`, `ANDROID_CERT_SHA256` | Optional | Passkeys. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional (all three or off) | Browser push. Not validated on real devices. |
| `FCM_SERVICE_ACCOUNT_JSON`, `PUSH_ENABLED`, `PUSH_NATIVE` | Optional | Native push. Not validated on real devices. |
| `SESSION_COOKIE`, `WEB_SESSION_COOKIE` | Optional (default off) | Cookie sessions; same-site API required. Staging: `on` + `WEB_SESSION_COOKIE=1` together. Production stays `off` until staging passes; `only` is not enabled in this release. |
| `ALLOW_UNVERIFIED_DB_TLS` | Never set normally | `1` lets `NODE_ENV=production` start with `DATABASE_SSL` other than `verify`. A deliberate, temporary exception; remove it. |
| Migrations | n/a | Current through **0043**; see `docs/MIGRATIONS.md` and `database/migration-state.sql`. |
| `PASSWORD_SIGNUP` | Optional | Off in production unless set. |
| `API_BASE_URL` | Required (web build) | HTTPS origin of the API; otherwise the default in `scripts/build-web.mjs` is used, which is probably wrong for your deployment. |
| `PUBLIC_APP_URL` | Optional (web build) | Must be https if set. Not required by the current flow. |
| `CONTACT_EMAIL`, `GRIEVANCE_OFFICER_NAME` | Required (production web build) | The build refuses without them when `VERCEL_ENV=production` or `REQUIRE_LEGAL=1`. **Never set `ALLOW_MISSING_LEGAL=1` for production**; it is for private previews. |
| `ANDROID_APK_URL`, `OTA_*`, `OFFLINE` | Optional (web build) | |

Checked 2026-12-06 with placeholder values (not real ones): with `REQUIRE_LEGAL=1` and neither variable the build exits 1; with both set, the generated `privacy.html` and `terms.html` contain the contact and officer name, and `data-deletion.html` contains the contact address. That shows the configured values are rendered. It does not show that the pages are legally sufficient; that needs review by a qualified person.
