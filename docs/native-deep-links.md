# Olora native deep-link integration

The web client handles the `olora` custom scheme through Capacitor's `App.addListener('appUrlOpen', ...)` and `App.getLaunchUrl()` APIs. The source archive currently contains the web client and Capacitor plugin dependencies, but does not contain a generated Android platform directory or `AndroidManifest.xml`.

## Expected routes

- `olora://auth/callback?wcim_state=<state>&code=<supabase-code>` — Supabase PKCE callback. The state value must match the value created before sign-in.
- `olora://instagram?status=<verified|denied|expired|taken|failed>` — result of Instagram verification.
- `olora://introduction/<uuid>` — open an introduction after authentication.

The Instagram return carries only a status word, never a code or token.

## Android manifest requirement

When the Android platform project is generated, add an exported VIEW/BROWSABLE/DEFAULT intent filter to the activity that owns the Capacitor WebView, with scheme `olora`. The auth callback must match host `auth`, path `/callback`; the Instagram return uses host `instagram`; introduction links use host `introduction`. Keep the filters narrow and verify that the installed app, not another app, receives the URLs.

Do not mark native deep links complete until all of these are tested on a physical Android device:

1. App closed: open each supported URL from an external browser/message app.
2. App already open: open each supported URL and confirm the existing WebView receives it once.
3. OAuth Custom Tab return: verify exact state matching after both warm and cold app launches.
4. Instagram return with each status shows the matching message.
5. No code, state or token appears in logs or analytics.
