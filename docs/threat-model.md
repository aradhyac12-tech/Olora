# Threat model: Slice 5.3 anti-abuse review (2026-11-30)

Method: code review plus adversarial tests on real PostgreSQL, the real Fastify app and Chromium. Self-review by the author of the code; no independent penetration test.

| Threat | Controls | Residual risk |
|---|---|---|
| **Fake accounts** | Optional verified-contact requirement for outreach; shared rate limits; daily quotas; reports and restrictions | Disposable email addresses; no CAPTCHA; with no mail provider the contact requirement is off |
| **Sybil clusters** | Community signal needs a verified-email counterpart 14+ days old, is yes/no, and never affects ranking or identity; no popularity inputs; affiliation and membership create no edges | A patient attacker with several aged accounts passes the signal and can build routes among their own accounts. Reaching a real person still needs that person to confirm |
| **Invitation spam** | Nothing is sent by the server; 10 active and 20 per day link caps; route ceilings per user and IP; revocation; blocks kill links; restrictions block creation | Links can be pasted anywhere outside Olora |
| **Impersonation** | Report from profile; evidence labels with consent; similar-name notice; viewer confirms the person; display-name change ends an identity check; moderation, restriction and appeal | Look-alike names and photos are possible until reported; no image matching |
| **False reports** | No automatic action; written reason required; appeal decided by someone else; reporter hidden from subject | Reviewer judgement; a subject may guess the reporter from context |
| **Community admin abuse** | Communities need staff approval; "verified" is staff-only; admins see only requesters and members who chose to be shown, via opaque references; no history access; an admin can appoint only an active, listed, unblocked and unrestricted member (at most 10); admins cannot remove or demote each other; the last admin cannot leave or step down | Admins can reject or remove unfairly; staff can suspend the community |
| **Fake affiliation** | Only staff create institutions and domains; public mail domains refused; email proves "member" only; one-use institution codes; no self-approval; expiry and revocation | A compromised institution admin or mailbox |
| **Malicious invitation links** | 256-bit random tokens, hashes only; token sent in the request body to the API; single answer for every dead link; preview shows only the sender; accepting needs sign-in and never creates trust by itself | The web link carries the token in the URL fragment, so anyone it is forwarded to can use it until spent, expired or revoked |
| **Account enumeration** | Generic not-found for lookups and links; failed-lookup lockout; name search is opt-in with minimum length and ceiling; non-member requests never say whether someone has an account | `EMAIL_TAKEN` at registration (pre-existing) |
| **Connector manipulation** | Connector must accept; may ignore or decline; sends the link personally; can revoke; pending queue capped at 10; off-network opt-out setting; introduction re-checks the live graph | Social pressure outside the product |
| **Harassment by introduction requests** | Open and daily limits; 30-day cooldown after a decline (target: all connectors; connector: that route); blocks; introduction suspension enforced by a database trigger | The message text of a first request can still be abusive; report and block are the response |
| **Repeated unwanted invitations** | Cooldown after a declined off-network request (name stored only as a hash in the cooldown key); three links per request; invited person can refuse without an account | Spelling a name differently, or choosing another connector, avoids the cooldown; each attempt still needs a connector to agree |
| **Encoded-path bypass** | Fixed in this slice: sign-in, restriction and shared rate-limit checks now use the route the router matched, not the raw URL (`/%761/me` previously skipped sign-in; the sign-in part predates Slice 5.3). `HEAD` is treated as `GET`. Covered by a test | New hooks must use the same helper |
| **Staff misuse** | Roles granted only by an operator with database access; checked on every call; conflict-of-interest rules; admin-only permanent suspension; append-only audit | A single admin is a single point of trust; database owners can alter anything |
| **Account pre-registration** | Password sign-up is off in production, so nobody can newly claim someone else's email | Accounts created earlier remain unverified; re-enabling sign-up needs email verification and password reset first |
| **Under-age use** | Server refuses use until an 18+ confirmation and terms acceptance are recorded | A self-declaration only; no age check |
| **Notification leakage** | Items carry an event name and request id, follow introduction visibility and hide blocked pairs | In-app only: nothing reaches a person who does not open the app |
| **Distributed rate limiting** | PostgreSQL-backed counters for registration, login, search and all new routes | The earlier Fastify per-process limiter also remains and is not distributed; it is not relied on as the only control. Database load under attack is untested |
| **Session theft / CSRF** | Unchanged bearer-token design: no ambient cookies, so classic CSRF does not apply; strict CSP | **Slice 5.2 is missing.** A token in localStorage is exposed to any script injection |
| **Data API exposure (Supabase)** | RLS with no policies; `security_invoker` view; grants revoked (file 0012) | Must be applied by the operator; not run against a live project |

---

# Threat model and security review (Slice 4)

Method: code review of every new file + adversarial tests on real PostgreSQL/HTTP (`relationships.integration`, `routes.integration`, browser e2e). The frontend is never the security boundary: every rule below is enforced by the API and, for the trust rule, again by the database.

| Area | Control | Evidence |
|---|---|---|
| **IDOR** | No relationship/invitation/block function accepts another user's id. Every query is scoped by the session user (participant check in SQL); non-participants get the same 404 as a nonexistent id. Block/report subjects are handles the caller legitimately holds, never user ids | HTTP IDOR test compares real vs fake id responses byte-for-byte; `foreign confirm/revoke/decline/permission` tests |
| **Instagram impersonation** | A handle becomes `verified` only after Meta's OAuth returns that account for the signed-in user; single-use hashed state, token discarded, one verified owner per Instagram account (DB unique index). Personal accounts cannot be verified (Meta limitation). | |
| **Token leakage (sessions)** | 256-bit random token, only SHA-256 stored (immutable column), shown once, replay returns `token:null`; never in a query string; stripped from the address bar; fragments are not sent to servers; CSP `referrer: no-referrer` | tests assert raw token absent from invitations, audit, idempotency rows and every list response |
| **Enumeration** | One generic `NOT_FOUND` for every unusable username; hidden/blocked/blocker/own/inactive look identical; malformed usernames never reach SQL; nonexistent connection ids = 404; introduction with dead token = same 422 as "no path" | tests |
| **Brute force** | usernames are guessable, so lookups need `discoverable=true` and failed lookups lock user (10) and IP (40) per 15 min, with `Retry-After`; locked callers cannot use even valid tokens | HTTP rate-limit test incl. account rotation from one IP |
| **Rate-limit bypass** | per user + per IP + DB quotas (50 active links, 30/day, reports/day, block cap 500) that hold across instances | quota tests. Limit: the in-process limiter is per instance (see limitations) |
| **Consent bypass** | consent and flag change atomically; engine, SQL view and triggers all require both sides; a path is re-validated under locks at create **and** accept | privacy tests; RACE tests |
| **Unauthorized confirmation** | confirm only by the participant whose confirmation is pending; foreign confirmation rows are rejected by DB trigger; a self-confirm cannot complete a relationship; leaked link cannot self-connect (inviter confirms each acceptor) | tests incl. raw SQL attempts |
| **Race conditions** | lock protocol (database-setup.md); block trigger takes the pair lock; path locking in `IntroductionService`; unique live pair index | 10 concurrency tests: concurrent accept (single/bounded/same-user/multi-link), confirm vs revoke, revoke/block/consent changes in flight during create and accept, stress |
| **SQL injection** | parameterised everywhere; the only interpolated fragments are fixed literals/column names or a clamped integer (`SET LOCAL lock_timeout`) | grep review; hostile-string tests |
| **XSS** | all dynamic strings go through `esc()`; avatars rendered with `referrerpolicy=no-referrer`; new photos are uploaded JPEGs served by the API with `nosniff` and `default-src 'none'`; CSP meta (`script-src 'self'`, no inline script/style) | e2e: `<img onerror>` name and `<b>` note render as text, `window.__xss` stays undefined |
| **Sessions** | unchanged scrypt + hashed bearer tokens; account delete re-checks password; 401 clears the client session | |
| **Private data leakage** | no foreign ids/emails/hashes/ended reasons in responses; errors are codes only | HTTP leak test |
| **Block bypass** | block ends relationships, removes edges (SQL + engine + trigger), makes links unavailable both ways, and is exclusive-locked against in-flight introductions | block tests, race tests |

## Findings
- **Fixed during review:** TxAbort rolled back a lazy expiry write (now returns a failure so it commits); frontend `call()` sent `Content-Type: json` with no body (Fastify 400 – logout never worked server-side; fixed and the API tolerates empty JSON bodies); async re-render wiped typed form input and tab switches showed stale data (draft preservation + refetch per tab).
- **Pre-existing, not changed (documented):** `POST /auth/register` returns EMAIL_TAKEN (account enumeration); authenticated search/introduction responses expose connector/target user ids; legacy `GET /v1/search?targetId=` still accepts a raw id (needs a UUID the caller already holds).
- **Open:** see known limitations.

## Photo uploads

- The server rebuilds each upload from an allow-list of JPEG segments, dropping metadata and trailing bytes, with size and dimension limits. It does not decode pixels.
- A photo address is random and works without sign-in for anyone who has it, until the photo is removed or hidden.
- There is no automated image moderation. Abusive or stolen photos are handled through reports and restrictions.
- Older https picture links remain until replaced; the viewer's browser still contacts that host.

## Saved data and offline launch

- The saved copy is readable by anyone with the unlocked device, and by any script running on this origin (as the session token already is; the Slice 5.2 secure-session work is still missing).
- It can be out of date: after a block or removal made elsewhere, the old entry can be on screen until the next answer from the server. The server still refuses every action on it. If the server cannot be reached, a notice says the content is what was last loaded.
- The service worker serves cached files first, so a new web release takes effect on the launch after the one that downloads it. To switch it off everywhere, build with `OFFLINE=false`: the new worker removes the saved files. A faulty `sw.js` is the main risk of this feature.

## Email codes, password reset and passkeys

| Threat | What stops it | What is left |
|---|---|---|
| Finding out who has an account | Starting a sign-up or a reset answers the same either way; the mail tells the owner. | Where mail is not configured but sign-up is open, the old form still says an address is taken. Do not run production that way. |
| Guessing a code | 6 digits, 5 tries per code, 10 minutes, per-address and per-IP limits kept in PostgreSQL. | About 5 in a million per code issued. |
| Mail flooding | 45 s between codes, 8 a day per address and purpose, per-IP ceiling. | Someone can use up another person's 8 codes for a day. |
| Password guessing | Per-IP limit and 20 tries per address per 15 minutes. | An attacker can make one address wait 15 minutes. |
| Stolen mailbox | A reset signs out every session and removes passkeys, and a notice is sent. | Whoever controls the mailbox can take the account. There is no second factor. |
| Stolen session adding a passkey | Needs the password again; Google-only accounts need a sign-in under 15 minutes old. A notice is sent when mail works. | |
| Replayed or phished passkey answer | Single-use server challenge, exact origin and domain checks, user verification required, signature counter. | The WebAuthn library (`@simplewebauthn/server`) is trusted. |
| Shared-address networks | None needed against attack. | The per-IP sign-up ceiling (20 starts an hour) can affect many real people behind one mobile-carrier address. |
