> **Historical document.** It describes the interface before the 2026-12 redesign (five-row Discover, Journal, Your week, eleven-row Profile). The current interface is described in `docs/PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md` and `docs/design-system.md`. Labels and screen names below may no longer exist.

# Slice 5.5 — Relationship & engagement engine: implementation report

## 1. Audit (source-grounded, before changes)
- **Introduction state machine already complete and kept unchanged:** `pending_connector → pending_target → accepted`, plus `declined`, `cancelled`, `expired`; enforced in `apps/api/src/introductions/stateMachine.ts` and by the database trigger `wcim_intro_guard` (illegal/terminal transitions refused, parties/message/expiry immutable), a unique index on open (requester, connector, target), advisory locks on the path, idempotency keys, audit rows. Three-party consent already holds: the target sees nothing until the connector accepts (`connector_accepted_at`).
- **Already present, reused:** in-app inbox with read state (`notification_outbox`, `InboxService`, 90-day window, block-aware), outcome feedback (`introduction_outcomes`), aggregate metrics (`metric_daily`), invitations with hashed expiring tokens and redemptions, communities with approval, onboarding checklist, Slice 5.4 four-tab navigation, grouped Connections, unified Introductions inbox, 5.4 Discover.
- **Gaps found:** no purpose for an introduction; no real progress view (only a status pill); no skills/interests/"can help" data; no suggestions with reasons or need-based search; no weekly summary; several brief-listed analytics events missing.

## 2. What changed
| Area | Change |
|---|---|
| Database | `0022_engagement` (reversible): `introduction_requests.purpose` (nullable, constrained list), `profile_discovery` (skills ≤10, interests ≤10, can-help, wants-to-meet, **one visibility switch per part, all default hidden**). No existing table duplicated; no destructive change. |
| Introductions | Optional **purpose** chosen in the request form (Meet a person, Career, Mentorship, Business, Education, Collaboration, Advice, Other), stored server-side, visible only to the three parties. API now returns `connectorAcceptedAt` (server time). |
| Progress tracker | Every introduction shows Request sent → connector agreed → recipient agreed → completed, derived only from server fields. A pending request is never shown as completed; a stopped request shows where and why it ended (declined / cancelled / expired). Completed requests show an "Introduced" panel that states no email or phone is shared. Optional feedback (existing) retained. |
| Discover | Below the always-visible search: **What do you need?** (category + plain-language description → deterministic keyword match against what people chose to publish, shown with "Matched on"), **People worth knowing** (every suggestion has a stated reason; empty-network users see an honest empty state with next actions), **Your week** (counts from real rows). |
| Reasons | "Connected to you through two confirmed relationships" (intermediary never named), "Member of a community you both belong to: X" (only if the other person shows membership), "Lists … as a skill/interest" and "Says they can help…" — always labelled **self-declared**. |
| Profile | New optional **Skills & interests** screen with a switch per part; states that Olora has not checked any of it. |
| Analytics | Aggregate counters only (no text, no identities): `discovery_search_performed`, `introduction_submitted`, `connector_accepted`, `connector_declined`, `introduction_completed`, `recipient_accepted`, `recipient_declined` (existing: `invite_created`, `invite_accepted`, `community_joined`). |
| Frontend structure | New module `web/discover.js` (registered in index.html, build, offline shell) instead of growing `app.js` further. |

## 3. Follow-up pass (migration `0023_notification_prefs`)
- **Notification preference:** Settings → "Show progress updates". Requests that need a person's answer (`introduction_requested`, `introduction_consent_needed`) can never be hidden. Hiding deletes nothing. Duplicate notifications were already impossible (unique `(request, recipient, event)`), and the inbox already ages items out after 90 days.
- **Background details:** optional industry, education, experience with one visibility switch; matches are reported as "their stated … matches" without sending the text.
- **Dashboard rates (staff analysts):** connector response %, recipient acceptance %, median hours to complete; small samples are suppressed.

## 4. What was not changed / not done
- State machine, consent rules, trusted-graph rules, invitation token handling, auth, sessions: unchanged.
- **Not implemented:** "ask for clarification" (needs a new message model and state-machine rules, not added speculatively); the six-step on-network composer (existing route-then-ask flow plus purpose is kept); community-specific opportunities (no data model; nothing faked); weekly *email* (no scheduler); **D1/D7/D30 retention** (only `last_active_on` is stored, so true cohort retention cannot be computed; adding an activity log is a separate privacy decision); email/push notifications.
- Recommendations are rule-based only. No AI or semantic matching exists or is claimed.

## 5. Privacy / security notes
- Suggestions only include people who are active, discoverable and opted in to being findable by name, not blocked or restricted, and not already connected. Skills etc. appear only when their owner switched them on; switching off removes the match immediately (tested).
- A suggestion's path reason never names or counts intermediaries; the tests assert the intermediary's name and username are absent from the response.
- Suggestion/need search is rate limited per user (60/hour) and per IP; the search text is never stored or logged, only a daily aggregate count.
- **Remaining security blockers (unchanged, explicit):** the browser keeps the bearer token in localStorage (Slice 5.2 secure-session/CSRF work is not complete and was not bypassed or claimed fixed); `DATABASE_SSL=no-verify` remains a limitation; the rate limiter for some routes is in-memory per process.

## 6. Test report — see section 6 of the final message and the run log below
Exact commands (clean unzip of the delivered tree, Node 22, PostgreSQL 16 local, Chromium via Playwright):
`npm ci` · `npm run typecheck` · `npm test` · `npm run test:db` · `npm run test:pgstore` · `npm run build` · `apps/api/tests/e2e/run-e2e.sh` (13 journeys).
New tests: `apps/api/tests/pg/engagement.integration.test.ts` (2), `apps/api/tests/e2e/engage.e2e.mjs` (journey).
Not run: Android build, real devices, screen-reader testing, SMTP/real email, real Supabase OAuth.

## 7. Next milestone
Slice 5.2 secure-session completion (httpOnly cookie + CSRF, verified DB TLS), then notification preferences and dedupe, then the six-step on-network composer and clarification requests.

## Addendum: Android build, permissions, notifications, passkeys (2026-12-02)

- **Build fix.** `@capacitor/geolocation` 8.x is Kotlin 2.1 and fails the Kotlin 1.9 APK builder. Replaced by Java-only local plugins (`plugins/location`, `plugins/notify`). Location now uses the WebView's `navigator.geolocation`.
- **Permissions** (`web/network.js`): one place checks status, explains why before the system prompt (phone app only), maps denied / unavailable / timeout to clear messages, offers "Open phone settings" when denied, and re-checks when the app returns to the foreground.
- **Phone notifications** (`plugins/notify`, Settings > Notifications): off by default; asks for the Android 13+ notification permission only when switched on. There is no push service, so a notice is shown only when the app is opened and finds something new. Nothing arrives while the app is closed. Real background push needs Firebase credentials and is not built.
- **Search.** The start of a username now matches people who allowed "findable by name", as the start of a name does. An exact username still always matches.
- **Sign-in speed.** The API is woken when Google sign-in starts; terms, profile and updates now load together after sign-in; the server records the provider email while it creates the session.
- **Passkeys.** Root cause of "not working" in the app: `olora-passkey` was missing from `package.json`, so the Android build did not include the plugin and the app hid the passkey option. It is now a dependency. Error messages now distinguish "no passkey provider on this phone" and "app signing key not published for the site". Passkeys also need `WEBAUTHN_RP_ID` and `ANDROID_CERT_SHA256` (the APK's signing certificate) set on both the API and the web build. Not verified on a real device.
- **Text.** Long explanatory lines on the main screens were shortened without changing what they promise.

## Addendum: visual refinement (Slice 5.6)

Researched current practice (Material 3 Expressive's shorter navigation bar, WCAG 2.2 contrast and target size, minimal-UI guidance on one radius family and a strict type scale) and applied it in `web/styles.css`:
- Cooler neutral palette, one ink accent, one blue for links and focus; dark theme mirrors it.
- Radii unified to 8 / 12 / 16 px; hairline borders, no shadows at rest.
- 48 px touch controls on phones; field borders at 3:1 contrast; 2 px focus ring.
- Ink primary button, outlined secondary, text links; inset-grouped list rows.
- Short translucent tab bar with an ink indicator (side rail on wide screens).
- Public home text shortened; the explanation of data use is kept because Google's review looks for it.
Not done: no automated contrast audit was run; contrast is by token choice. Screens were reviewed as screenshots at phone width in light and dark.

## Addendum: phone number confirmation (Slice 5.6)

A saved contact number can be confirmed with a six-digit code (`POST /v1/contact/phone/code`, `/verify`; migration 0024). Same rules as email codes: salted hash only, 10 minutes, 5 attempts, one live code, one a minute, 5 a day, single use. Saving a different number clears confirmation; a code sent for an old number cannot confirm a new one. The code travels through a replaceable `Texter` (`apps/api/src/trust/texter.ts`): `whatsapp` (Meta Cloud API, authentication template), `webhook` (any relay or Android SMS-gateway phone), `console` (development). With none configured, the API answers `DELIVERY_UNAVAILABLE` and the app hides the option; nothing is pretended.
- **Not verified:** delivery through WhatsApp or any webhook has only been tested with a fake HTTP client. No real message was sent from here.
- **Cost, honestly:** there is no dependable free SMS service. WhatsApp's authentication messages are billed per message after Meta's allowances; the webhook route is free only if you run your own sender. The mandatory-phone rule remains on hold; the number is still optional.

## Addendum: Telegram phone confirmation

A free alternative to SMS/WhatsApp. The person taps "Confirm with Telegram", opens a one-time link to the bot (valid 30 minutes, stored only as a hash), taps Start, then Share my number. The number is accepted only when Telegram says the contact is the sender's own and it matches the saved number. The webhook requires the secret header (constant-time compare). Tested with a fake Telegram client only; a real bot has not been exercised. Migrations 0025 and 0026; row security in database/supabase/0022_enable_rls_telegram.sql. A link belongs to the first Telegram account that opens it.

## Addendum: Slice 5.7 — simpler screens and Telegram hardening

**Screens.** Introductions now has three sections (Needs your response, In progress, Completed; declined, cancelled and expired items sit under Completed with their own status). Connections shows Received, Your connections and Sent, with past connections folded away. Profile has five destinations (Edit profile, Trust & verification, Privacy & safety, Settings, Help & support) plus Sign out; Account & Security, Skills & interests, Invitations and Communities moved into Settings. Discover keeps the search as the one visible task; the other ways to find people, suggestions and the weekly summary sit in a folded "More ways to find people" that loads nothing until opened. Several repeated sentences were shortened. Introduction rules, consent and every API contract are unchanged.

**Telegram.** A link can be claimed by one Telegram account only (checked in the update and enforced by a unique index, migration 0026); replay, four concurrent starts and an expired earlier claim are tested. Row security for `telegram_links` is `database/supabase/0022_enable_rls_telegram.sql`, and `run-db-tests.sh` checks that `anon` has no privilege. The sign-out/account-switch path now stops the polling timer and clears the link. Telegram API failures log only the numeric error code and any retry delay. Links last 30 minutes everywhere.

**Not done in this slice** — see `docs/release-security-plan.md`: cookie sessions with CSRF protection, verified database TLS, and a production RLS audit. Real-device Android testing was not performed.

## Addendum: Slice 5.8 — required steps after sign-in

After sign-in, and before the app opens, a member is taken through up to three steps, one per screen with "Step n of N": confirm the email (a code to the account's own address), save and confirm a mobile number (text code or Telegram, the existing flow; the number cannot be removed on this screen), and add a password. `GET /v1/account/setup` tells the app which steps apply. A step is required only when this server can deliver it (mail for the email and password steps; a text provider or the Telegram bot for the number), so a missing provider never locks anyone out. If the check cannot be made (offline, an older server) the app opens as usual. After everything is done the app does not wait for the check on later launches; it looks again in the background at most once a day. `REQUIRE_ACCOUNT_SETUP=false` switches the whole thing off.

Adding a password (`POST /v1/account/password/code`, then `/password/add`) needs a one-time code sent to the account's own email, so a stolen session alone cannot attach a password; the code is single use, bound to that address, and expires in 10 minutes. Migration 0027 adds the `password_add` code purpose. This applies to existing members too: they see the steps at their next sign-in.

## Slice 5.9 — Home + Living Thread + Living Orbit
- Home is a new first tab (five tabs). Living Thread = one SVG line in the Home moment card; its state (quiet/live/waiting) and sentence come only from `state.inbox` and `state.conns`. People worth knowing (3 max) and Your week moved from Discover to Home (`O.homeWorth`, `O.homeWeek` in `web/discover.js`); Discover keeps search, needs, communities.
- Living Orbit (`web/orb.js`, same single orb): people with introductions on sit slightly closer and larger; selected info shows "Connected since <month year>" (from `confirmedAt`); when connections change live, stayers glide, new people grow out of You with one ring, leavers fade; frames run only during the transition.
- Home suggestions show a real error state with retry when offline; offline shell/cached-data behaviour unchanged (service worker + saved state + "Showing what was last loaded").
