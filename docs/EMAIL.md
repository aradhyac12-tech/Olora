# Email (Resend)

## What changed
- **Existing pieces reused.** The `Mailer` interface (`apps/api/src/trust/mailer.ts`) and the `notification_outbox` table already existed. There is still one outbox: email is a new delivery channel next to the in-app list and phone push, tracked in its own columns (migration 0052).
- **Resend client.** Kept as one small HTTPS call (no new npm package: the official package would add a dependency for the same single request). `MailError` says whether a failure is permanent. A new `html` field and an `Idempotency-Key` are sent.
- **Dispatcher.** `apps/api/src/email/service.ts` runs every 20 s from `main.ts`. It claims rows with a lease (`SKIP LOCKED`), so two API instances cannot send the same email.
- **Templates.** `apps/api/src/email/templates.ts`: Graphite & Porcelain, one ink button (#1F2328, with its own dark-mode colours), a plain link under it for apps that hide buttons, HTML plus plain text, everything escaped, buttons only to our own https origin.
- **Security notices.** The two "password changed" notices now carry the HTML version too.

## Which events send email
| Event | Who | Source |
|---|---|---|
| Welcome | the new member | created in the same transaction as the account (password sign-up and first Google sign-in) |
| Introduction invitation | the connector | `introduction_requested` |
| Introduction waiting for answer | the target, only after the connector agreed | `introduction_consent_needed` |
| Introduction accepted | requester and connector | `introduction_accepted` |
| Connection request | the person asked | `connection_requested` |
| Connection confirmed | the person who confirmed first, when the other confirms | `connection_confirmed` |
| Community request accepted | the new member | `community_approved` |
| Password changed | the account owner | `AccountSecurityService` (existing) |
Sign-up codes, reset codes and contact verification continue through the existing Olora flows (same Mailer). Declined, cancelled and expired introductions are not mailed.

## Safeguards
- One row per (request, recipient, event) already existed; welcome and connection rows have their own unique indexes. The provider also gets `olora-outbox-<id>` as idempotency key.
- Retries: 1, 2, 4, 8 minutes, then stop (5 tries). 400/401/403/404/422 never retry. No request waits for email.
- Not mailed: blocked pairs, people who may not see the event in the app, suspended or deleted accounts, events already read in the app, events older than 48 h. Existing history was marked "skipped" by the migration, so switching email on mails nobody retroactively.
- Introduction emails are generic: no names, no message text, no addresses of anyone else.
- Logs hold the outbox id, event and outcome only.

## Stopping emails, bounces and complaints (migration 0057)
- **Stop.** Every email except security notices and codes ends with "Stop these emails" (`/?unsubscribe=<key>`): the page asks once, then `POST /v1/email/unsubscribe/:key`, signed in or not. Opening the link alone changes nothing, because mail scanners open links. Mail apps get the standard one-click headers (`List-Unsubscribe`, `List-Unsubscribe-Post`) when the API knows its own https address (`RENDER_EXTERNAL_URL`, set by Render). The same choice is one switch in Settings, "Email me too".
- **Bounces and complaints.** Resend > Webhooks > add `https://<api>/v1/email/events` with `email.delivered`, `email.bounced`, `email.complained`; put its signing secret in `RESEND_WEBHOOK_SECRET`. A hard bounce or a complaint stops non-security mail to that address (kept only as a hash). A temporary bounce does not. Unsigned or older than 5 minutes = refused. Without the secret the address does not exist.
- Without migration 0057 emails still go out; the stop link then opens Settings, and there is no suppression list.

## Environment
| Variable | Where | Value |
|---|---|---|
| `MAIL_PROVIDER` | Render API | `resend` |
| `RESEND_API_KEY` | Render API (secret) | the key from resend.com/api-keys (sending access, domain heyolora.com) |
| `EMAIL_FROM` | Render API | `Olora <hello@heyolora.com>` |
| `RESEND_WEBHOOK_SECRET` | Render API (secret, optional) | `whsec_…` from Resend > Webhooks |
| `APP_BASE_URL` | Render API | `https://heyolora.com` (already in render.yaml; unset falls back to this; a malformed value stops startup) |
Vercel: nothing. The web app never sends email and must never receive the key (no `VITE_` or `NEXT_PUBLIC_` prefix).
Also set `PASSWORD_SIGNUP=true` only after step 4 of the checklist passes.

## Supabase Auth SMTP (set in the Supabase dashboard; code cannot do this)
Dashboard > Authentication > Emails > SMTP Settings > Enable Custom SMTP:
- Sender email `hello@heyolora.com`, sender name `Olora`
- Host `smtp.resend.com`, port `465`, username `resend`, password = the same Resend API key
- Save, then Authentication > URL Configuration: Site URL `https://heyolora.com` and the redirect URLs you already use must stay unchanged.
Supabase keeps sending its own confirmation, magic-link and reset mails for Google/OAuth sign-ins; this only changes the sender. Olora's own sign-up and reset codes do not use Supabase. Optional: paste branded versions of Supabase's templates (Authentication > Emails) keeping `{{ .ConfirmationURL }}` and `{{ .Token }}` unchanged.

## Deploy
1. Merge, apply migration `0052_email_delivery` (adds columns, no mail is sent by it), deploy the API.
2. Render > API service > Environment: set the four variables above, save (restarts the API; it refuses to start with a clear message if one is wrong).
3. Do the Supabase SMTP settings.

## Manual production checklist (nothing here has been done by me)
1. Resend dashboard: domain heyolora.com shows Verified.
2. API logs after deploy show no config error; `/v1/trust/capabilities` shows `emailDelivery: true`.
3. Create a test account with a real inbox: the welcome email arrives from `Olora <hello@heyolora.com>`, passes SPF/DKIM (Gmail > Show original), renders on phone and desktop.
4. Request a sign-up/reset code: the code email arrives; sign in works.
5. Make an introduction between three test accounts: connector gets one email, target one after the connector agrees, requester and connector one when accepted. Refresh pages: no extra emails.
6. Block a test account and repeat: no email to the blocker.
7. Resend dashboard > Emails: every message Delivered; SQL `select email_outcome, count(*) from notification_outbox group by 1`.
8. Supabase: Google sign-in and "Send magic link" still work after the SMTP change.
9. Rotate the Resend key if it was ever pasted in chat.

## Not verified
Tests replace Resend with a recording stand-in. The Resend call is built from Resend's published API and has never reached the live service from here. Supabase SMTP and deliverability are untested.
