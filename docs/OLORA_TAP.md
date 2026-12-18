# OLOra Tap: meet in person

Share your card with someone in front of you; **nothing connects until both people confirm.**

## 1. Status: implemented vs physically tested

| Capability | Implemented | Tested |
|---|---|---|
| Exchange sessions API (start, redeem, read, confirm, reject, cancel), migration 0048 | yes | **automated, PostgreSQL** (11 tests) |
| Web Tap screen: QR show, link paste, cards, confirm / decline, cleanup | yes | **automated, Chromium** (`tap` journey incl. contrast and tap-target audit) |
| QR scanning with the camera (`BarcodeDetector`, jsQR fallback) | yes | **NOT tested with a real camera.** The link path (same redeem call) is tested. |
| Android NFC: HCE service, reader mode, Capacitor plugin `OloraTap` | source written | **NOT built, NOT run, NOT tested on any phone.** No Android project or device exists in this workspace. |
| iPhone NFC | **not provided** | n/a: iPhones are served by the QR code only. |

Do not describe NFC as working until it has passed the device checklist in section 9.

## 2. Platform matrix

| From \ To | Android (app) | iPhone (app/web) | Web |
|---|---|---|---|
| Android (app) | QR **or** NFC tap (NFC untested) | QR | QR |
| iPhone | QR | QR | QR |
| Web | QR | QR | QR |

No Android Beam (removed from Android 14), no iPhone phone-to-phone NFC claim, no Bluetooth proximity, no location.

## 3. Architecture

```
Host phone                         API (Fastify + PostgreSQL)                    Guest phone
start ───────────────────────────► tap_exchanges row: token_hash, expires 120 s
  ◄─ one-time token (shown once)
QR / NFC carries only the token ─────────────────────────────────────────────► read token
                                    redeem (single use, row lock) ◄────────────  POST /v1/tap/redeem
poll session ► exchanged, peer = guest          guest gets peer = host
both fetch the other's card with the EXISTING card API (POST /v1/discovery/profile)
confirm ─► one-sided: recorded only ... second confirm: ConnectionService.createPendingOn + confirmOn in ONE transaction
```

Reuse: `ConnectionService` (new `confirmOn(c, …)` is the old `confirm` body run inside the caller's transaction; behaviour unchanged), `DiscoveryService.card`, `PgRateLimiter`, the route guards, `wcim_users_blocked`.

## 4. Backend

Routes (all signed in, restriction gate and rate limits apply):

| Route | Purpose | Limit |
|---|---|---|
| `POST /v1/tap/sessions` `{via:'qr'\|'nfc'}` | host starts; returns `{session, token}`; cancels the host's earlier open exchange | 12 / 10 min |
| `POST /v1/tap/redeem` `{token}` | guest redeems; single use | 20 / 10 min (per person, and per IP ×5) |
| `GET /v1/tap/sessions/:id` | participants only; lazily expires | 90 / min |
| `POST /v1/tap/sessions/:id/confirm` | idempotent | 30 / 10 min |
| `POST /v1/tap/sessions/:id/reject` | after an exchange; ends it for both | 30 / 10 min |
| `POST /v1/tap/sessions/:id/cancel` | host or guest leaves before both confirmed | 30 / 10 min |

States: `waiting_for_peer → exchanged → confirmed (one side yes) → completed`, plus `expired`, `cancelled`, `rejected`.
`expired` is set lazily on read, redeem and confirm. A stranger, a wrong participant, a replayed, expired-and-unknown or malformed token all answer **404** (redeem of an expired code that exists answers 410); own code answers 400.

Database (migration `0048_tap_exchange`, with `.down.sql`): table `tap_exchanges` (host, guest, `token_hash` SHA-256 unique, status, via, `expires_at`, per-side confirmation times, `relationship_id`), one open exchange per host (partial unique index). No profile data is stored. Audit is the row's own timestamps (no personal data beyond the two user ids); rows hold no tokens.

## 5. Security controls

- Token: 24 random bytes (192 bits), base64url, 32 characters; only its SHA-256 is stored; shown once; life 120 s; redeemed once under `SELECT … FOR UPDATE`.
- The QR contains `<app url>#/tap/<token>` (a fragment, so it is not sent to any server or log). It carries no username, id, email, session or redirect.
- Authenticated start, redeem and decisions; participant check on every read and write; suspended accounts and blocked pairs look like an unknown code.
- Block and quota checks come from `createPendingOn` (unchanged); an existing connection completes the exchange without a duplicate.
- Concurrent confirmation from both phones is serialised by the row lock and creates exactly one connection (tested).
- Cards come from the existing card API, so they show only permitted fields: unconnected viewers see the locked card. Email, phone, location, contacts and internal ids are never in a Tap response.
- No automatic connection, introduction or message.

## 6. QR protocol

Content: `https://<app origin>/#/tap/<32-char token>` (native app: its configured public URL). Scanning with a phone camera opens the web app; a signed-out person signs in first and the token is used once afterwards (kept in `sessionStorage` only until then). Inside the app, the camera is read through `BarcodeDetector` or the vendored jsQR; "Paste a link instead" is the manual fallback.

## 7. NFC (Android only): HCE architecture and APDU protocol v1

- AID `F0 4F 4C 4F 52 41 01` (proprietary `F0` + "OLORA" + `01`), `android:requireDeviceUnlock="true"`, category `other`.
- Reader → `00 A4 04 00 07 <AID> 00`. Phone → `01 ‖ token(32 ASCII) ‖ 90 00` while sharing; `69 85` when not sharing or expired; `6D 00` for anything else.
- Roles are **not** reversed on the phone. Both phones alternate short random turns of "show my token" and "read" (0.9 to 1.6 s). The first phone that reads the other redeems its token; the server then tells the host who redeemed, and **both fetch each other's card through the session**. This gives the two-way result without relying on role reversal.
- Safety: `arm()` sets a deadline of at most 5 s and every APDU re-checks it; the plugin disarms on stop, pause and destroy; the web layer stops on leaving the screen, on `visibilitychange`, and when the exchange ends. Reader mode is disabled after every turn. `requireDeviceUnlock` blocks use at the lock screen.
- Capability checks at runtime (`OloraTap.status()`): `supported`, `enabled`, `hce`. States shown to the person: ready, NFC off, not supported.
- Duplicate APDUs are harmless: the token is a lookup key redeemed once on the server.

Plugin files: `plugins/tap/android/…` (`OloraTapPlugin.java`, `OloraTapHceService.java`, manifest with `NFC` permission, optional `nfc` / `nfc.hce` features, `res/xml/olora_tap_apdu.xml`). Registered as the dependency `olora-tap` (file:plugins/tap).

## 8. Native install (not yet done in this workspace)

1. `npm ci && npm run build`.
2. `npx cap add android` (no generated project exists in the repository) then `npx cap sync android`; the plugin's manifest is merged by Gradle.
3. Build a debug APK and install it on two NFC phones.

## 9. Device test checklist (all NOT RUN)

Two Android phones with NFC and HCE; each with an account. (1) NFC on, both open Tap, "Show my code", hold backs together: one phone should open the other's card within ~5 s, and the other should follow. (2) NFC off: the screen says so, the QR works. (3) Lock the screen mid-exchange: nothing is shared. (4) Background the app: sharing stops. (5) Tap the same phone twice quickly: one connection only. (6) Phone without NFC: QR only. (7) Leave the screen: `adb shell dumpsys nfc` shows no active emulation. Record the result per phone model.

## 10. Known limits and open items

- NFC has never run on a device; reliability, timing of the alternation and OEM quirks are unknown.
- Camera scanning is untested on real hardware; the paste-link path is the tested equivalent.
- The Orb is not redesigned; the Tap screen uses its own small animated ring (respects "reduce motion").
- `olora.app` is used only when no public URL is configured in a native build: set `PUBLIC_APP_URL` so QR links open the right site.
- Tap uses the existing "acquaintance" relationship type; the people can change nothing about it at this step.
