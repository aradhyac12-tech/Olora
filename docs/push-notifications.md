# Phone push (FCM)

What it does: while the app is closed, a new introduction update reaches the phone as a short, generic notification ("Something is waiting for your answer." or "You have a new update."). No names or message text are ever sent. Tapping it opens Introductions.

Server (built, tested with a mocked FCM): `apps/api/src/push/` (HTTP v1 sender with no library, dispatch service), table `device_tokens` + `notification_outbox.pushed_at` (migration 0028, Supabase RLS file 0023), routes `PUT /v1/devices/push` and `POST /v1/devices/push/remove`. A worker pass runs every 15 seconds. The same visibility rules as the in-app list apply (the target hears nothing until the connector accepts; blocked pairs and switched-off progress updates are skipped).

## Setup
1. Firebase project `heyolora`, Android app `com.heyolora.app`. Its client config is `android-config/google-services.json` (not a secret).
2. Render: set `FCM_SERVICE_ACCOUNT_JSON` to the service-account key JSON. Never commit it. Rotate the key if it was ever pasted into a chat or file.
3. Apply migration 0028 (and on Supabase `database/supabase/0023_enable_rls_push.sql`).
4. Build a NEW APK: the app uses `@capacitor/push-notifications` (a native plugin, so an over-the-air update is not enough). The APK builder must place `google-services.json` at `android/app/google-services.json` and apply the `com.google.gms.google-services` Gradle plugin. If your builder has no field for it, push stays off and nothing else breaks.
5. In the app: allow notifications when Olora asks (or Profile > Settings > Phone notifications). Then press **Send a test notice** in Settings: it says whether the server can send, how many of your devices are signed up, and how many the notice service accepted.

Not covered: connection requests (they have no outbox row yet, so no push); iOS; verified delivery on a real device (not testable here).

## Contacts permission (fixed in the same build)
`READ_CONTACTS` was never declared in the app manifest, so Android refused the request without showing a dialog and the app could only report "denied". It is now declared in `plugins/location/android/src/main/AndroidManifest.xml`. A "denied" answer before the app has asked is no longer treated as final: the app asks once with its own explanation, and only a refusal of that request shows "Open phone settings". Needs a new APK.

## Build flag: `PUSH_NATIVE` (no longer needed)
Registering for push in an APK built without `google-services.json` crashes the app natively (JS cannot catch it). Since 2026-12-18 the installed app reports this itself: `OloraNotify.firebase()` answers `{ ready: true }` only when the APK carries the `google_app_id` resource that the google-services Gradle plugin writes. The web code registers for push only then. An APK built before this method existed answers nothing, so push stays off there and it cannot crash. `PUSH_NATIVE=1` in a web build still forces push on (old behaviour); leave it unset.

## Signing key fingerprints (APKForge)
APKForge signs every release APK with the keystore saved in its settings (GitHub secret `APKFORGE_KEYSTORE_B64` in `aradhyac12-tech/apkforge-builds`). Each build log prints the certificate. For that key:
- SHA-1: `88:5C:B7:FD:DA:AE:10:0A:59:52:E5:47:53:05:0B:F5:B1:18:BE:7D`
- SHA-256: `D3:1C:F2:F4:1D:96:34:DD:BE:F7:67:16:1B:FB:4A:3C:9B:77:60:C1:5B:23:83:B9:77:A0:BC:63:A7:20:22:BA`

FCM itself does not need them; Firebase uses them for Google sign-in, Dynamic Links and App Check. The SHA-256 is also what passkeys in the app depend on: it is kept in `android-signing.json`, which the website build (`assetlinks.json`) and the API both read. If the keystore in APKForge ever changes, read the new values from the build log ("V2 Signer: certificate SHA-1 digest").
