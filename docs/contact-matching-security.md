# Contact matching: design, threat model and limits

Status: implemented in migration 0031 and `apps/api/src/discovery/{finding,matchTokens}.ts`. Verified by `apps/api/tests/pg/contactMatch.integration.test.ts` and `apps/api/tests/contactScan.test.ts`. This replaces matching on unsalted SHA-256 of every user's email address.

## What the feature does

A member can switch on "let people find me through their contacts" (email) and, separately, "also match phone numbers". Both are off by default. If they also look through their own contacts, Olora tells them which of those people are already members, are visible, have switched the same option on, and still have a **verified** email (or verified phone). Nothing connects automatically and nobody is notified.

## Before (what the audit found, F-03 and F-04)

* The phone sent `sha256(email)` for each contact. The server compared it with `sha256(users.email)` computed for **every user row on every request** (a full scan).
* sha256 of an email is not anonymous: anyone who sees the hash can test guesses offline. There was no key, so a leaked request log or database copy exposed the addresses of anyone guessable.
* Rate limit: 12 requests × 100 values per hour per account, and no daily ceiling.

## Options compared

| | Server-keyed HMAC (chosen now) | OPRF | Private Set Intersection |
|---|---|---|---|
| What the server sees in a request | A fingerprint (sha256) of each contact value | A blinded value it cannot link to the contact, and it never learns the contact | Nothing about non-matching contacts; only the intersection is learned |
| Stored table resists a database-only leak | **Yes** (needs the key) | Yes | Yes |
| Resists someone who can read the request itself | **No** (sha256 can be guessed) | Yes | Yes |
| Resists an account guessing many values | Limited by rate limits and caps | Same, plus the server can rate limit blind queries | Same |
| New code and dependencies | A few lines (Node `crypto`) | Needs a vetted OPRF implementation (RFC 9497) on the phone **and** the server, in an Android WebView | Heavy protocols and bandwidth for large address books |
| Operational cost | A secret in the environment, rotation | A key, a protocol library, client builds | Highest |
| Decision | **Implemented** | **Recommended next step** if contact matching becomes a core feature: do it with an audited library, not hand-rolled | Not justified at this scale |

HMAC is **not** anonymity and is **not** PSI. It protects what is stored. It does not hide a contact value from someone who can read the request, and an account can still test whether a specific address belongs to a member (limited as below).

## What is sent, stored and inferable

| Data | Where | Kept? |
|---|---|---|
| Raw email or phone | Read on the phone only | Never sent |
| `sha256(normalised value)` | Phone to API over TLS, up to 100 per request | Not stored, not logged. Counts only (`contact_match_usage`) |
| `HMAC-SHA256(key_v, channel ":" sha256hex)` | API computes it from the request, probes the index | Not stored for the requester. **Stored for members who opted in** as `contact_match_tokens` |
| Who matched whom | Result of one request | Not stored. The result list is returned and forgotten |

Someone with the database but not the key learns that tokens exist, not the addresses. Someone with the key and the database can test guesses (the key must stay out of the database, logs and builds). Someone who can read a request learns the fingerprints in it and can test guesses against them.

## Controls implemented

* Tokens are made only on the server. The key is `CONTACT_MATCH_KEYS` (environment), never in the repo, the browser, the APK or the database. A missing key in production switches the feature off instead of falling back.
* Tokens carry a key version. A new key signs new tokens; rotating = add the new key first, `maintain()` backfills, then remove the old key; `maintain()` deletes tokens of versions no longer configured. Verified by the rotation test.
* A token is dropped by database triggers the moment the member's email, verification row or phone changes, or the account is deleted (`ON DELETE CASCADE`), and is only created for members who opted in and whose value is verified.
* A unique index `(channel, key_version, token)` makes each lookup one index probe (see performance below).
* Matching requires: the requester opted in and has a verified email; the candidate opted in (email: `by_contacts`, phone: `by_phone`), is active, discoverable, not blocked either way, not restricted, and still verified.
* Abuse ceilings: 120 requests per hour (route), 20,000 values per day and 300 revealed members per day per account. A request with more than 100 values is refused.
* Phone numbers are matched only if both sides turned phone matching on and the number is **verified** (`user_contacts.verified_at`). Numbers saved without a country code are not guessed; the app counts and reports them.
* Constant-time comparison is not needed in application code: equality is decided by the database index on a 256-bit MAC, not by comparing secrets in a loop.
* Raw values, fingerprints and tokens are not logged. Errors do not echo submitted values (tested).

## Remaining limitations (stated plainly)

1. The fingerprint on the wire is guessable by someone who can read a request. Only OPRF/PSI would fix that.
2. A determined attacker with many verified accounts can still test addresses at about the caps above per account. The caps, the verified-account requirement and the opt-in of the target bound this; they do not eliminate it.
3. A member who opts in, then verifies later, gets a token immediately only through the verify routes and within five minutes otherwise (`maintain()` runs every five minutes).
4. Backfill happens inside `maintain()` and on opt-in; there is no one-off job for very large tables yet.

## Performance evidence

Seeded database `explain_db`: 200,000 users, each with a verification row, opt-in row and token; one request with 100 values (50 members, 50 strangers). Single PostgreSQL 16 instance on the test machine; **not a production load test**.

| | Plan | Execution time (4 runs) |
|---|---|---|
| Before: hash each user's email per request | Parallel sequential scan of `users` (about 66,650 rows removed per worker) | 90.8, 122.5, 131.8, 110.6 ms |
| After: unique-index probe per token | 100 index scans on `contact_match_tokens_lookup`, then primary-key lookups | 1.8, 2.8, 1.6, 2.3 ms |

The old cost grows with the number of users; the new cost grows with the number of submitted values. Larger scales were not measured.
