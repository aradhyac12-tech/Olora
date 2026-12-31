# Notifications: what Olora sends, and why

Research basis (searched 2026-12-04): send only with a real reason and watch per-type opt-outs (Meta developer notification best practices); never ask for browser permission on first visit, explain first, then ask on a tap (Chromium blog, web.dev "Permission UX"); a blocked browser permission cannot be asked again (web.dev); Android 13+ notifications are off until the app asks, use channels and ask in context (Android developer docs); too many categories become unmanageable (LinkedIn settings discussion).

## What is sent
| Category | Event | Push | Default |
|---|---|---|---|
| Needs your answer | introduction or connection request, consent needed, someone asks to join a community you run | Yes | On |
| Progress | accepted / declined / cancelled / expired, connection confirmed, community request answered | Yes | On (`progressUpdates` switch) |

`apps/api/src/account/events.ts` is the one list: for each event its sentence, whether it is also emailed, whether it needs an answer, and which screen it opens. Every sentence is fixed text: no names, no message text. A tap opens that screen (`open`: introductions, connections or communities). Quiet hours hold messages (for up to a day) and never drop them. A request that was already answered or read is not announced.

## What is deliberately NOT sent
Streaks, "N new people", profile-view counts, recommendation nudges, anything derived from contacts, anything about someone who has not agreed to be visible, marketing.

## When permission is asked
Only when the person has just asked someone something (an open introduction or connection request), once, with "Not now" remembered. Never at sign-up. Settings always has it.

## Not built
A reminder before an introduction expires; security alerts for a new sign-in.

## How it works
`notification_outbox` row → `PushService.dispatch` (every 15 s) → browser subscriptions (Web Push, VAPID, aes128gcm, Node `crypto`, no library) and phone tokens (FCM) → `push_outcome` records `sent`, `no_device` or `failed`. Subscriptions are limited to real push-service hosts (SSRF guard). A row is claimed with a lease (`SKIP LOCKED`), so two passes never push it twice; a phone that already got it is not sent it again when another device failed; retries after 1, 4 and 16 minutes, then it stops. Dead subscriptions and phone tokens are removed (FCM names them in `error.details[].errorCode`). Per person: 5 browsers, 5 phones.

## Turn on
API: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (see `env-vars.md`); apply `database/apply-0036.sql`. Without them the Settings card does not appear.

## Verified / not verified
Verified: payload encryption round-trip (decrypts with the browser's keys), VAPID signature, endpoint allow-list, status mapping, subscription ownership and caps, one generic push per event, quiet-hours hold and release, preference validation (Postgres), Settings UI flow in Chromium (blocked state, explanation before the browser question, "Not now" asks nothing, quiet hours persist).
NOT TESTED: delivery to a real browser push service (Chrome, Firefox, Safari), notification display and click-through on a real device, Android 13 permission and channel behaviour in the app, iOS.
