# Phone push (FCM)

What it does: while the app is closed, a new introduction update reaches the phone as a short, generic notification ("Something is waiting for your answer." or "You have a new update."). No names or message text are ever sent. Tapping it opens Introductions.

Server (built, tested with a mocked FCM): `apps/api/src/push/` (HTTP v1 sender with no library, dispatch service), table `device_tokens` + `notification_outbox.pushed_at` (migration 0028, Supabase RLS file 0023), routes `PUT /v1/devices/push` and `POST /v1/devices/push/remove`. A worker pass runs every 15 seconds. The same visibility rules as the in-app list apply (the target hears nothing until the connector accepts; blocked pairs and switched-off progress updates are skipped).

## Setup
1. Firebase project `heyolora`, Android app `com.heyolora.app`. Its client config is `android-config/google-services.json` (not a secret).
2. Render: set `FCM_SERVICE_ACCOUNT_JSON` to the service-account key JSON. Never commit it. Rotate the key if it was ever pasted into a chat or file.
3. Apply migration 0028 (and on Supabase `database/supabase/0023_enable_rls_push.sql`).
4. Build a NEW APK: the app uses `@capacitor/push-notifications` (a native plugin, so an over-the-air update is not enough). The APK builder must place `google-services.json` at `android/app/google-services.json` and apply the `com.google.gms.google-services` Gradle plugin. If your builder has no field for it, push stays off and nothing else breaks.
5. In the app: Profile > Settings > turn on phone notifications (Android asks permission), then test with a second account.

Not covered: connection requests (they have no outbox row yet, so no push); iOS; verified delivery on a real device (not testable here).

## Contacts permission (fixed in the same build)
`READ_CONTACTS` was never declared in the app manifest, so Android refused the request without showing a dialog and the app could only report "denied". It is now declared in `plugins/location/android/src/main/AndroidManifest.xml`. A "denied" answer before the app has asked is no longer treated as final: the app asks once with its own explanation, and only a refusal of that request shows "Open phone settings". Needs a new APK.

## Build flag: `PUSH_NATIVE`
Registering for push in an APK built without `google-services.json` crashes the app natively (JS cannot catch it). The web build therefore leaves phone push off unless `PUSH_NATIVE=1` is set. Set it only after the APK is built with `android-config/google-services.json` in place, then rebuild the web bundle/OTA.
