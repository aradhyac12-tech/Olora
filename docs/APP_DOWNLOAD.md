# App download and app updates

**By itself (since 2026-12-28):** every merge to `main` makes APKForge build the app. When it is ready APKForge calls `POST /v1/app/apkforge` (address in `apkforge.json`) with a private link. The server fetches the file only from APKForge's storage, and publishes it only when it carries a valid v2 signature by the key in `android-signing.json`, is `com.heyolora.app` and has a higher build number (`apps/api/src/admin/apkFile.ts`, `appRelease.ts`). There is no shared password: the signature is the proof.
`scripts/app-version.mjs` runs after `cap sync` and gives each build a rising number (minutes since 1970) and a version such as `2026.12.28-1a2b3c4d`. The code at the end stands for the native part: an installed app with the same code is not asked to install anything, because web files arrive over the air. The website always offers the newest file.
**A new signing key:** run `node scripts/add-signing-key.mjs <fingerprint>` (APKForge's build log prints it as “Certificate SHA-256”). Without it passkeys in the app fail and its builds are refused as updates. An app signed with the old key has to be uninstalled once. Keep the old key in the list while such apps are installed.
Before this, every APKForge build had build number 1, so a second upload would have been refused.
The upload form below stays as the way by hand.

**Website:** the home page shows "Download for Android" once an administrator has published an app file (Admin > App updates > Upload the app). Until then it says that the app cannot be downloaded yet. If the server is asleep the page asks again for about a minute.
The upload form reads package, build number, version and signing key from the chosen file. It refuses another app, and a file signed with a key other than the one in `android-signing.json`. The file comes from APKForge: open the newest Olora build and download the APK.
The GitHub check also builds an app file, but with a throw-away key, so it must not be published.
The button links to `GET /v1/app/download`, which redirects to the newest uploaded file, so the link never changes.
`GET /v1/app/release` (public, rate limited) returns the newest version, build, size and notes. `ANDROID_APK_URL`, if set at build time, is only a fallback shown before anything is published.

**Installed app:** it compares its own build number with the newest release (at start, when reopened, every 30 min). If a newer one exists a card offers "Update the app".
Tapping it downloads the file over https (size checked) and opens Android's installer. The `OloraInstaller` plugin (`plugins/installer`) does this.

**Limits, honestly:** Android never lets an app install itself silently. The person must tap Update and confirm in the system installer, and allow "Install unknown apps" for Olora once.
The new file must be signed with the same key as the installed app, or Android refuses it. Each upload needs a higher build number than the last (the existing rule), and that number must match the `versionCode` inside the APK, or apps will keep offering the same update.
The installer plugin is new native code: it needs one new app build (Android Studio / Gradle sync) before installed apps get the in-app installer. Until then they open the download in the browser instead.
Not tested: the plugin has not been compiled or run on a phone; the public endpoints and web button are covered by tests.
