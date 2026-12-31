# Data retention

Enforced by `apps/api/src/growth/retention.ts` (runs 30 seconds after the API starts, then hourly; idempotent and safe on several instances). Change the code and this page together.

On a host that sleeps when idle (for example Render's free plan), the job runs only while the API is awake, so deletion can happen later than the period shown.

| Data | Kept |
|---|---|
| Saved copy on the member's own device (profile, connections, introductions, notifications) | Removed on sign-out or when the sign-in ends; ignored and removed when more than 7 days old at the next launch |
| Terms acceptance (version, time, 18+ confirmation) | Until the account is deleted |
| In-app notifications | Shown for 90 days; removed with their introduction request or the account |
| Uploaded profile photo | Until replaced, removed, or the account is deleted |
| One-time codes (hashed) | 7 days after expiry |
| Sign-up and password-reset codes (hashed code, email address; for a sign-up also the name and password hash) | Deleted by the hourly job once 24 hours old; removed with the account |
| Passkey challenges | A few minutes; removed after expiry |
| Passkeys (public key, name, last use) | Until removed, a password reset, or account deletion |
| Institution invitation codes (hashed) | 90 days after expiry |
| Invitation links (hashed) and their responses | 90 days after expiry or revocation |
| Off-network request: typed name, context, message | Request expires after 30 days. Text erased 30 days after it closes; erased immediately if the named person declines through the link or deletes their account |
| Off-network request record (no text) | Deleted 180 days after it closes |
| Identity evidence pointers (a reference such as a ticket number, never a document) | Until their `retention_until` (730 days) |
| Closed reports and their notes | 365 days after closing; longer while an appeal on that report is open |
| Moderation decisions | 730 days; longer while the restriction is in force or an appeal is open |
| Identity-check appeals | 730 days after decision |
| Verification history | 730 days |
| Trust audit events (identifiers and codes only) | 730 days |
| Private messages and activity plans | While both accounts exist. A message both people removed from their view is deleted by the hourly job. See `docs/OLORA_BRIDGE.md` |
| Copies of reported messages | As long as their report |
| Unanswered activity plans | Marked expired after 14 days or at their start time |
| Rate-limit counters | Until their window ends |
| Banned-email hashes (permanent suspension, account later deleted) | 2 years from deletion |
| Daily aggregate metrics | Kept; counts only, no person identifiers |

Account profile, connections, verification state, community memberships and introductions are kept while the account exists. Retention for data created before Slice 5.3 (introductions, relationship audit events, sessions) is unchanged by this slice and has no new automatic limit.

## Account deletion

Immediate:

- Removed with the account: profile, credentials, sessions, connections, blocks, contact and identity verification, evidence pointers, affiliations, verification history, community memberships, invitation links, appeals, restrictions, outcomes, staff roles, private conversations with their messages and plans (for both people), off-network requests you sent or were asked to connect, and reports you filed or that were about you (with their internal notes).
- Kept with the person removed from it: moderation decisions and audit events (the account reference becomes empty) until their periods above end.
- Off-network requests that named the deleted person are closed and their name, context and message erased.
- If the account was permanently suspended, a SHA-256 hash of the email is kept for 2 years to stop re-registration. A hash of an email address can be matched by anyone who already knows the address, so it is still personal data.
- Backups held by the database provider follow that provider's schedule; nothing in this codebase controls them.

## People who are not members

A name and optional context typed into an off-network request is information about someone who has not signed up. Only the requester and the chosen connector can read it. No profile, account or contact record is created. A person who receives a link can decline without registering, which erases it.

| Identity verification attempts that never verified (name, date of birth, credential mask and fingerprint) | 90 days, deleted by `idv.purge()` every 6 hours. Entered details are wiped when a check ends. See `docs/IDENTITY_VERIFICATION.md` |
| Photo, age and document checks: pictures, results, sessions, fingerprints | see the table in `docs/TRUST_CHECKS.md`; `ChecksService.maintain()` runs every 5 minutes |
