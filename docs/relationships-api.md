# Relationship API (Slice 4)

All routes are under `/v1`, need `Authorization: Bearer <session token>`, accept/return JSON, and return errors as `{"error":{"code":"…"}}` (plus `fields:[…]` names for validation errors; submitted values are never echoed). Bodies are parsed with Zod (`apps/api/src/contracts/index.ts`); unknown keys are rejected. Mutations that create things need an `Idempotency-Key` header (8–128 chars `[A-Za-z0-9._:-]`).

Route table: `apps/api/src/social/routes.ts` (framework-agnostic). `server/app.ts` registers it on Fastify.

| Method + path | Purpose | Notes |
|---|---|---|
| `GET /username/check?username=` | availability + why-not | |
| `PUT /profile/username` | `{username}` | 3–30 chars `[a-z0-9._]`, unique, reserved words blocked, 7-day change cooldown (`USERNAME_TAKEN`, `USERNAME_COOLDOWN`) |
| `POST /connections/request` | `{username, relationshipType, note?}` | creates a **pending** relationship (you confirmed, they must confirm) |
| `GET /connections?status=` | mine (`all|pending|confirmed|ended`) | other person's id/email never returned |
| `GET /connections/:id` | one of mine | non-participant → 404 |
| `POST /connections/:id/confirm` | the pending participant confirms | both confirmed ⇒ relationship `confirmed` |
| `POST /connections/:id/decline` | pending participant refuses | |
| `POST /connections/:id/revoke` | either side withdraws/ends (terminal, idempotent) | |
| `PUT /connections/:id/permission` | `{allowIntroductions}` | only your own flag; pauses/restores traversal without ending |
| `GET /blocks`, `POST /blocks`, `DELETE /blocks/:id` | `{subject}` where subject is `{connectionId}` \| `{introductionId, party}` — **never a raw user id** | idempotent; unblock does not restore anything |
| `POST /reports` | `{subject, reason, details?, alsoBlock?}` + Idempotency-Key | one open report per (reporter, reported, kind) |
| `GET /profile`, `PATCH /profile` | own display name and optional profile text | picture links are not accepted |
| `PUT /profile/photo`, `DELETE /profile/photo` | `{image}`: base64 baseline or progressive JPEG, at most 100 KB and 512 px a side | metadata is stripped; 20 changes an hour |
| `GET /avatars/:key` | public image at an unguessable address | 404 when removed, or the owner is inactive or restricted from view |
| `PUT /privacy` | `{discoverable?, acceptsIntroductions?}` — separate consents, atomic with the consent record | defaults false |
| `PUT /identities/:id/visibility` | `{isPublic}` | only verified identities can be public |
| `POST /introductions` | `{connectorId, message, targetId \| targetUsername}` | an unknown/hidden/blocked username answers like "no eligible path" (422) |
| `GET /account/export`, `POST /account/delete` | own data JSON; delete needs `{confirm:"delete my account", password?}` | |
| legacy | `GET /search?targetId=`, introductions list/get/transitions, auth | unchanged |

## Terms and notifications
| Route | Body / answer | Notes |
|---|---|---|
| `GET /policy`, `POST /policy` | `{version, accepted}`; accept with `{version, adult: true, terms: true}` | Until accepted, signed-in requests answer `403 TERMS_REQUIRED` except sign-out, this route, own export and deletion, moderation status and appeals. 409 if the version is out of date. |
| `GET /notifications` | `{items, unread, waiting: {introductions, connections}}` | newest 20 within 90 days; ids and event names only; hidden between blocked people |
| `POST /notifications/read` | `{upTo}` | marks the caller's own items |

`POST /auth/register` answers `403 SIGNUP_DISABLED` when password sign-up is off.

## Status codes
400 INVALID_INPUT · 401 UNAUTHENTICATED · 403 FORBIDDEN / PROFILE_PRIVATE / INVALID_CREDENTIALS · 404 NOT_FOUND / NOT_FOUND · 409 INVALID_STATE / ALREADY_CONNECTED · 410 EXPIRED · 422 NOT_ELIGIBLE / IDEMPOTENCY_CONFLICT · 429 RATE_LIMITED / QUOTA_EXCEEDED (with `Retry-After`) · 500 INTERNAL (no detail).
A username that is unknown, not discoverable, yours, or tied to a blocker/blocked/inactive account always answers the same `NOT_FOUND`.

## Rate limits (in-process; `social/rateLimit.ts`)
mutations 60/min/user · username lookups 20/min/user and 60/min/IP · failed lookups lock a user at 10 and an IP at 40 per 15 min · connection requests quota-limited · block/report/identity 20/min · export 5/hour · failed delete-password 5 per 15 min.

`GET /v1/users/by-username/:username` may include `communityConnections` only when the target explicitly enabled public trust-count visibility. The field is an aggregate of currently trusted Olora relationships, not identity verification.

## Slice 5.5 additions
- `POST /v1/introductions` accepts optional `purpose` (`meet|career|mentorship|business|education|collaboration|advice|other`); introduction records now include `purpose` and `connectorAcceptedAt`.
- `GET|PUT /v1/profile/discovery` — own skills, interests, can-help, wants-to-meet and a visibility switch for each (default hidden).
- `POST /v1/discover/people` `{need?, q?}` → `{result:{people:[{displayName,avatarUrl,username,headline,reasons:[{kind,text,selfDeclared}]}],searched,terms}}` (rate limited 60/hour/user).
- `GET /v1/insights/week` — the caller's own counts for the last 7 days.
- Slice 5.4 follow-ups: `GET|PUT /v1/finding`, `POST /v1/finding/contacts`, `POST|DELETE /v1/finding/here`, `GET /v1/finding/nearby`.
- `GET|PUT /v1/notifications/preferences` `{progressUpdates}`; `PUT /v1/profile/discovery` also takes `industry`, `education`, `experience`, `showBackground`; `GET /v1/analytics` rates now include `connectorResponsePercent`, `recipientAcceptancePercent`, `medianHoursToComplete`.
