# Notifications: what Olora sends, and why

Research basis (searched 2026-12-04): send only with a real reason and watch per-type opt-outs (Meta developer notification best practices); never ask for browser permission on first visit, explain first, then ask on a tap (Chromium blog, web.dev "Permission UX"); a blocked browser permission cannot be asked again (web.dev); Android 13+ notifications are off until the app asks, use channels and ask in context (Android developer docs); too many categories become unmanageable (LinkedIn settings discussion).

## What is sent
| Category | Event | Push | Default |
|---|---|---|---|
| Needs your answer | `introduction_requested`, `introduction_consent_needed` | Yes | On |
| Progress | accepted / declined / cancelled / expired | Yes | On (`progressUpdates` switch) |

Every message is generic ("Something is waiting for your answer." / "You have a new update."). No names, no message text. Tapping opens the Introduction screen. Quiet hours hold messages (they are sent afterwards, for up to a day) and never drop them; everything still shows in the app inbox.

## What is deliberately NOT sent
Streaks, "N new people", profile-view counts, recommendation nudges, anything derived from contacts, anything about someone who has not agreed to be visible, marketing.

## Not built yet (suggestions, each needs a real event first)
Connection request received/confirmed (no push event exists yet), reminder before an introduction expires, security alerts (new sign-in, passkey added). These would be added as new outbox event types with their own switch.

## How it works
`notification_outbox` row → `PushService.dispatch` (every 15 s) → browser subscriptions (Web Push, VAPID, aes128gcm, Node `crypto`, no library) and phone tokens (FCM) → `push_outcome` records `sent`, `no_device` or `failed`. Subscriptions are limited to real push-service hosts (SSRF guard). Dead subscriptions are removed. Per person: 5 browsers, 5 phones.

## Turn on
API: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (see `env-vars.md`); apply `database/apply-0036.sql`. Without them the Settings card does not appear.

## Verified / not verified
Verified: payload encryption round-trip (decrypts with the browser's keys), VAPID signature, endpoint allow-list, status mapping, subscription ownership and caps, one generic push per event, quiet-hours hold and release, preference validation (Postgres), Settings UI flow in Chromium (blocked state, explanation before the browser question, "Not now" asks nothing, quiet hours persist).
NOT TESTED: delivery to a real browser push service (Chrome, Firefox, Safari), notification display and click-through on a real device, Android 13 permission and channel behaviour in the app, iOS.
