# Security and infrastructure review (Phase 2A, A7)

Status words: PASS verified by a test I ran · FIXED changed and tested · OPEN not fixed · BLOCKED needs access I do not have.

## F-12 Push honesty — FIXED
`notification_outbox.pushed_at` only meant "dispatch finished". It was also set when the person had no phone registered or every send failed, so it could be read as delivered.
Migration `0032_push_outcome` adds `push_outcome` (`sent`, `no_device`, `failed`). `PushService.dispatch` records what really happened. The pg test now asserts `sent` for a delivered push and `failed` for a refused one.
The app's own copy was already honest ("nothing arrives while the app is closed" unless push is configured). Push stays off until `PUSH_NATIVE=1` and `google-services.json` are applied by the builder: BLOCKED (needs Firebase credentials and an Android build).
Push text is generic ("Something is waiting for your answer."); a test checks that no message text or names are sent.

## F-13 Content Security Policy — FIXED (web), PARTIAL overall
`connect-src` was `'self' https:` (any HTTPS host). The build now writes `'self'` plus the API, the Supabase sign-in origin and the update-manifest origin only.
`img-src https:` stays on purpose: profile photos may come from any public HTTPS host (the client already rejects IPs, localhost and credentials in URLs). Narrowing it would break existing profiles; the safer long-term fix is to proxy or upload every photo.
`script-src 'self'` and `style-src 'self'` (no inline) are unchanged. Native Android WebView CSP and the API's own headers were not re-audited.

## F-14 Database TLS — OPEN, BLOCKED
`render.yaml` runs `DATABASE_SSL=no-verify`: the link is encrypted but the server is not authenticated, so an on-path attacker between Render and Supabase could impersonate the database. Not fixed, because it needs Supabase's CA file and a live connection to prove `verify` works.
Steps: download the CA from the Supabase dashboard (Database settings, SSL), add it to the Render service, set `NODE_EXTRA_CA_CERTS` to its path and `DATABASE_SSL=verify`, redeploy, and check `/healthz`. The code path (`verify`) already exists.

## Token storage and XSS — PARTIAL
The session token is in `localStorage` (`wcim.session`). Any script that runs on the page can read it. Mitigations in place: strict CSP with no inline script, an `esc()` helper for HTML, and 10 `innerHTML` uses in `web/`. I did not review each of the 10 for unescaped input in this phase: NOT TESTED. Moving to an HttpOnly cookie would be a larger change (CSRF handling, native wrapper) and is not done.
Expired or revoked sessions: the stored token is removed on the first `UNAUTHENTICATED` response and the person lands on sign-in (new e2e `session`, PASS).

## F-17 Secrets — OPEN (action for you)
Nothing here writes secrets into the repository. The earlier Firebase key and Telegram token exposure still needs rotation outside the repo; I cannot confirm from here that the Firebase key was rotated. `CONTACT_MATCH_KEYS` is a new server-only secret: generate with `openssl rand -base64 32 | tr '+/' '-_' | tr -d '='`, store it in Render only, keep old versions until `maintain()` retires their tokens.
