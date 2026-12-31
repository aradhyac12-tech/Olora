# API contracts: Trust Center, moderation, discovery and growth (Slice 5.3)

Source of truth: `apps/api/src/trust/routes.ts` (routes), `apps/api/src/contracts/trust.ts` (request schemas), the service files (response types). Update this page with them.

## Conventions

- Base path `/v1`. JSON in and out. `Authorization: Bearer <token>` unless marked **public**.
- Every body is parsed strictly: unknown keys are `400 INVALID_INPUT`. Send `{}` for actions with no fields.
- Success bodies are wrapped under one key, named in the tables (`{ "invite": … }`). Errors are `{ "error": { "code": … } }`.
- Staff routes answer `404 NOT_FOUND` to anyone without the role. The `admin` role satisfies every role check. Roles are granted only with `scripts/grant-role.mjs`.
- `:id` is a UUID; anything else is `404`.
- `Idempotency-Key` (8-128 characters) is required on `POST /impersonation-reports` and `POST /offnet`.
- A suspended account gets `403 ACCOUNT_RESTRICTED` everywhere except sign-out, `GET /me`, `/profile`, `/capabilities`, `/trust`, `/moderation/me`, `/account/export`, `POST /account/delete` and `POST /appeals`. An introduction restriction blocks starting or accepting introductions and invitations; declining, cancelling and revoking stay available.

## Error codes added or newly relevant

| Code | HTTP | Meaning |
|---|---|---|
| `CONTACT_NOT_VERIFIED` | 403 | This action needs a verified contact (when `REQUIRE_VERIFIED_CONTACT` is on). |
| `ACCOUNT_RESTRICTED` | 403 | A moderation restriction applies. |
| `CONFLICT_OF_INTEREST` | 403 | Staff cannot decide a matter they are party to, or an appeal of their own decision. |
| `CODE_INVALID` | 422 | Wrong, used or expired one-time code. (Not 401: the web client signs out on 401.) |
| `COOLDOWN` | 429 | Too soon to repeat (code resend, identity re-application, declined introduction or off-network request). |
| `QUOTA_EXCEEDED`, `RATE_LIMITED` | 429 | Daily/open limits; route ceilings. |
| `DELIVERY_UNAVAILABLE` | 503 | No email provider is configured, or sending failed. |
| `REVIEW_UNAVAILABLE` | 503 | No identity review method is configured. |
| `ALREADY_EXISTS`, `INVALID_STATE`, `DUPLICATE_OPEN` | 409 | State conflicts. |
| `NOT_ELIGIBLE` | 422 | The graph or policy does not permit it. Deliberately gives no detail. |

## Capabilities and Trust Center

| Route | Body | Returns |
|---|---|---|
| `GET /capabilities` | | `capabilities`: `emailDelivery`, `identityReview` (`manual`/`provider`/`unavailable`), `requireVerifiedContact`, `phoneVerification: false`, `inviteChannels: ["link"]` |
| `GET /trust` | | `trust`: `contact`, `identity`, `affiliations`, `community`, `privacy`, `access`. Four independent dimensions; there is no combined score or badge. |
| `GET /trust/history` | | `history[]`: `dimension`, `event`, `from`, `to`, `reasonCode`, `byYou`, `at` (reviewer identities omitted) |
| `PUT /trust/privacy` | any of `findableByName`, `showContactVerified`, `showIdentityCheck`, `showMutualConnections`, `showAccountAge`, `allowOffnetRequests` (at least one) | `privacy` |

Discoverability, introduction acceptance and the community count stay on the existing `PUT /privacy`.

## Contact verification (email only)

| Route | Body | Returns / notes |
|---|---|---|
| `POST /contact/code` | `{}` | `201 code`: `expiresAt`, `resendAfter`. 10-minute code, 60 s cooldown, 5 per day, 5 attempts. |
| `POST /contact/verify` | `{ code }` (6 digits) | `contact`. A code works once. |

A Google sign-in with a provider-verified email counts as `method: "oauth_provider"`.

## Identity check

| Route | Body | Returns / notes |
|---|---|---|
| `POST /identity/request`, `/withdraw`, `/resubmit` | `{}` | `identity`: `status`, `reviewMode`, `method`, `checks`, `reasonCode`, dates, `canRequest`, `canAppeal`, `appealOpen` |
| `GET /review/identity` | | reviewer: `queue` |
| `POST /review/identity/:id/claim` | `{}` | reviewer; `:id` is the applicant's user id |
| `POST /review/identity/:id/decision` | approve: `{ decision, method, checks (all three), expectedName, evidenceReference? }`; otherwise `{ decision: "reject"|"need_info"|"revoke", reasonCode }` | `identity`. `expectedName` must match the current display name. |
| `GET /review/identity/:id/evidence` | | reviewer: pointers only; never exposed on profile routes |

States: `none → requested → in_review → needs_info | verified | rejected`, plus `revoked`, `expired`, `withdrawn`. No file upload exists.

## Institutions and affiliations

| Route | Body | Notes |
|---|---|---|
| `GET /institutions?q=` | | approved directory (admins also see suspended) |
| `POST /institutions` | `{ name, type, domains[] }` | admin. Types: `university`, `college`, `company`, `professional_organization`, `other`. Public mail domains refused. |
| `PUT /institutions/:id/status` | `{ status: "approved"|"suspended" }` | admin |
| `PUT /institutions/:id/admins` | `{ username, admin }` | admin |
| `GET` / `POST /institutions/:id/codes` | `{ relation, expiresInDays 1-30 }` | institution admin; code shown once, single use |
| `POST /institution-codes/:id/revoke` | `{}` | |
| `POST /affiliations/email/start` | `{ institutionId, email }` | address must be on a registered domain |
| `POST /affiliations/email/verify` | `{ code }` | result is `relation: "member"`: proves control of the address, not current enrolment or employment |
| `POST /affiliations/redeem` | `{ code }` | institution invitation |
| `POST /affiliations` | `{ institutionId, relation, method: "admin_confirmation"|"manual_review", note? }` | creates a pending claim. Relations: `student`, `staff`, `alumni`, `employee`, `member` |
| `POST /affiliations/:id/withdraw` | `{}` | |
| `PUT /affiliations/:id/visibility` | `{ visible }` | |
| `GET /review/affiliations` | | identity reviewer or that institution's admin |
| `POST /review/affiliations/:id/decision` | `{ decision: "approve"|"reject"|"revoke", reasonCode?, evidenceReference? }` | no self-decisions |

## Impersonation, moderation, appeals

| Route | Body | Notes |
|---|---|---|
| `POST /impersonation-reports` | `{ subject: { username } | <connection subject>, reason, details?, evidenceUrl? (https), alsoBlock? }` + `Idempotency-Key` | `201 report`. Reasons: `impersonating_me`, `fake_identity`, `duplicate_profile`, `misleading_affiliation`, `stolen_photo`, `deception`. A link is accepted only for `impersonating_me`, `duplicate_profile`, `stolen_photo`. |
| `GET /reports/mine` | | `reports[]` with status and any information request |
| `POST /reports/:id/reply` | `{ text }` | when information was requested |
| `GET /moderation/me` | | restrictions and decisions about you; never the reporter |
| `POST /appeals` | `{ actionId, reason }` or `{ subject: "identity_check", reason }` | one per decision |
| `GET /moderation/reports?status=open|closed` | | moderator |
| `GET /moderation/reports/:id` | | facts, notes, history |
| `POST /moderation/reports/:id/notes` | `{ note }` | internal only |
| `POST /moderation/reports/:id/actions` | `{ action, reason, targetId?, days? 1-90 }` | `dismiss`, `request_info`, `restrict_profile`, `suspend_temporary`, `suspend_introductions`, `suspend_permanent` (admin, reason ≥ 20), `remove_affiliation`, `revoke_identity`. Staff accounts can only be acted on by an admin. |
| `POST /moderation/restrictions/:id/lift` | `{ reason }` | |
| `GET /moderation/appeals` | | |
| `POST /moderation/appeals/:id/decision` | `{ decision: "upheld"|"denied", note }` | never by the original decision maker; `upheld` reverses it |

Filing a report changes nothing about the reported account.

## Discovery

| Route | Body | Returns |
|---|---|---|
| `POST /discovery/profile` | `{ username }` | `profile`: owner-supplied details, consented evidence, mutual connections, introduction route, count of similar names. Asks the viewer to confirm; never preselects. |
| `POST /discovery/confirm` | `{ username }` | records one anonymous aggregate "right person" count |
| `POST /discovery/search` | `{ query, communityId? }` | `search`: up to 10 results with `reasons[]`. Needs 3+ characters; only people who opted in to name search. No popularity input. |

## Invitation links

| Route | Body | Notes |
|---|---|---|
| `GET /invites` | | your links; tokens are never listed |
| `POST /invites` | `{ maxUses? 1-10, expiresInDays? 1-30 }` | `201 invite` with `token` and `paths.web` / `paths.app`, shown once. Default 7 days. |
| `POST /invites/:id/revoke` | `{}` | |
| `POST /invites/preview` | `{ token }` | **public**. Sender (and requester, only once signed in). Dead, unknown, blocked and malformed all give `404`. |
| `POST /invites/decline` | `{ token }` | **public** |
| `POST /invites/redeem` | `{ token, decision, relationshipType?, knowsInviter?, makeDiscoverable? }` | `result`: `outcome`, `connection` (`pending`/`existing`/`none`). Never creates a trusted connection by itself. |

## Off-network introduction requests

| Route | Who | Notes |
|---|---|---|
| `GET /offnet/connectors` | requester | your confirmed connections who allow these requests |
| `GET /offnet` | any party | `offnet`: `{ requests[], invitedMe[] }` |
| `POST /offnet` `{ connectionId, targetName, targetContext?, message }` + `Idempotency-Key` | requester | contact details in name/context are refused. Nothing is sent. |
| `POST /offnet/:id/respond` `{ decision }` | connector | ignoring it lets it expire (30 days) |
| `POST /offnet/:id/invite` | connector, after accepting | one-time link, 7 days, at most 3 per request |
| `POST /offnet/:id/revoke-invite` | connector | |
| `POST /offnet/:id/cancel` | requester | |
| `POST /offnet/:id/withdraw` | invited member | |
| `POST /offnet/:id/introduce` | requester | starts a normal introduction; requires both connections confirmed and the invited person to have chosen to be findable and to accept introductions |

Statuses: `pending_connector`, `connector_accepted`, `target_joined`, `introduced`, `connector_declined`, `target_declined`, `cancelled`, `expired`.

## Communities

| Route | Body / notes |
|---|---|
| `GET /communities?q=&type=&mine=true|false` | name, type, verification, join method, approximate count only with consent and 10+ members. No member directory. |
| `POST /communities` | `{ name, type, location?, description, membershipRules?, joinMethod: "open"|"approval"|"code"|"affiliation", institutionId?, memberCountVisible? }`; pending until staff approve. Types: `university`, `college`, `professional_organization`, `workplace`, `alumni_network`, `local_community`. |
| `POST /communities/:id/join` | `{ code?, showMembership? }` |
| `POST /communities/:id/leave` | `{}` |
| `PUT /communities/:id/visibility` | `{ show }` |
| `GET /communities/:id/manage` | community admin: pending requests and members who chose to be shown, as opaque `memberRef` |
| `POST /communities/:id/members` | `{ memberRef, decision: "approve"|"reject"|"remove"|"make_admin" }`. `make_admin` needs an active, listed member (409 `INVALID_STATE`); 422 `NOT_ELIGIBLE` for a blocked, restricted or inactive account; at most 10 administrators. Administrators cannot demote or remove each other. |
| `POST /communities/:id/step-down` | `{}`; become a member again. The last administrator cannot (409 `INVALID_STATE`) |
| `PATCH /communities/:id` | `{ description?, membershipRules?, memberCountVisible?, rotateCode? }` |
| `GET /review/communities`, `POST /review/communities/:id/decision` | staff admin: `{ status: "approved"|"rejected"|"suspended", verified }` |

Membership never creates a relationship or a route.

## Onboarding, outcomes, analytics

| Route | Notes |
|---|---|
| `GET /onboarding`, `PUT /onboarding` `{ dismissed }` | steps are derived from real data |
| `GET /outcomes`, `PUT /introductions/:id/outcome` `{ outcome: "connected"|"wrong_person"|"no_contact" }` | requester and target of an accepted introduction |
| `GET /analytics` | analyst: aggregates only; values 1-4 appear as `"<5"`; percentages withheld for small samples. A successful introduction is one both sides marked `connected`. |

## Route ceilings

Stored in PostgreSQL, per user and (at 5×) per IP: code send 5/h, code check 15/h, identity request 5/h, institution code send 5/h, redeem 10/h, appeal 10/h, name search 20/10 min, invite create 20/h, invite redeem 20/h, off-network link 15/h, join 20/h. Impersonation reports 10/h per user and 50/h per IP; off-network create 15/h and 60/h; public invite routes 30/10 min per IP; reads 240/min.

## Changes to existing behaviour

- `POST /introductions`: a decline now starts a 30-day cooldown (`429 COOLDOWN`). The target's refusal covers every connector; a connector's refusal covers that route.
- Connection listings report `communityConfirmed` in place of the former `communityConnections` count.
- Account export includes the new data; account deletion also erases off-network names and notes about the deleted person.
