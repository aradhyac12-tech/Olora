# OLOra visible-action inventory and implementation plan (taken before any edit)

Source audited: `olora-ui-pass.zip` (web/app.js, discover.js, network.js, trust.js, orb.js, signin.js, staff.js, update.js, webpush.js, styles.css).
Method: read every render function; machine check (`/tmp/deadcheck.mjs`, same logic kept in `scripts/audit-actions.mjs`) that every `data-do` has a handler, every `go` target has a view, every form has a handler.
Result of the machine check on the unmodified source: **0 dead controls** (every control reaches a handler). The problems are duplication, hierarchy and copy, not broken buttons.

"Works" below means: the handler and endpoint exist and the code path is traced. It does not mean it was run on a device.

## Baseline (unmodified source)
| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` | 259 / 259, 0 skipped |
| `npm run build` | OK |
| E2E `signin`, `passkeystate` | pass |
| E2E `nav` | **fails at baseline**: "horizontal scroll on Connections at 200% text (477 > 320)" caused by four `.chip` buttons in `.connnav` |

## Inventory

### Home (tab `home`)
| Label | Action / destination | Works | Duplicates | Essential | Decision | Backend |
|---|---|---|---|---|---|---|
| Notifications bell | `tab introductions` | yes | Introduction tab | no (shortcut with badge) | keep, compact | `/v1/notifications` |
| Profile avatar | `tab profile` | yes | Profile tab | no | keep, compact | none |
| Living Thread + one line | none (status) | yes | stats card repeats it | yes | keep, refine | `/v1/connections`, `/v1/notifications` |
| "Your network" card (counts, Open Connections) | `tab connections` | yes | repeats Thread line and tab | no | **remove** | none |
| People worth knowing strip (8 cards) | `openProfile` | yes | Find people repeats the list | yes | keep, limit **3** | `POST /v1/discover/people` |
| Explore more in Connections | `tab search` | yes | none | yes | rename "Find more people" | none |
| Your week card (5 lines + actions) | `tab ...` | yes | repeats inbox, Connections | no | **replace** with compact "Recent activity" only when something happened | `GET /v1/insights/week` |
| Relationship Journal card, Open your journal | view `journal` | yes | Connections and Introduction histories | no | **remove card; defer destination** (view code kept, unreachable) | `GET /v1/journal` kept |
| People you may know (contacts) card | `findContacts` | yes | More ways to connect | no | **move** to More ways to connect | `/v1/finding` |
| Get notified on your phone (Allow / Not now) | `devAllow`, `devLater` | yes | also shown on Connections | no | **one placement**, Introduction tab, once, only after first introduction activity | Capacitor Notify, FCM |
| Onboarding checklist (on Find people only) | `onboarding*` | yes | none | partly | keep, not on Home |
| `window.Olora.homeWorth/homeWeek/journalEntry/homePeople/devAskCard` hooks | extension points | yes | n/a | no | **remove** hooks from Home; modules export plain functions | none |

### Connections (tab `connections`, internal `search`)
| Label | Action | Works | Duplicates | Essential | Decision | Backend |
|---|---|---|---|---|---|---|
| My connections / Find people / Nearby and contacts / Communities (4 chips) | tab / go | yes | Profile rows repeat Nearby and Communities | no | **two chips**; others under "More ways to connect" | none |
| Your network at a glance (orb, fold) | none | yes | n/a | yes | keep as "Your network" with renamed modes | `/v1/connections` |
| Everyone / New / History | `orbMode` | yes | n/a | yes | **rename**: All connections / Recently connected / Connection timeline | none |
| Received / Your connections / Sent / Past connections | groups | yes | n/a | yes | keep | `/v1/connections` |
| Confirm, Decline, Withdraw request | connection lifecycle | yes | n/a | yes | keep | `POST /v1/connections/:id/...` |
| Manage (confirmed rows) | `connMore` | yes | n/a | yes | keep, quiet | none |
| Allow introductions through this connection | `perm` | yes | account-level switch is different | yes | keep, explain difference | `PUT /v1/connections/:id/permission` |
| Remove, Block, Report | `revoke`, `blockConn`, `reportConn` | yes | Trust Center > Safety has Report | yes | keep | relationship + safety |
| Invite someone you know (row in hub) | view `invites` | yes | Profile > Invitations, Settings > Invitations, Find people fold | no | **one destination**: More ways to connect | `/v1/invites` |
| Empty state: Find someone, Invite someone | `tab search`, `go invites` | yes | n/a | yes | keep first, relabel second "More ways to connect" | none |
| "Both of you confirmed these. Use Manage..." | text | n/a | repeats subtitle | no | remove | none |

### Find people (section of Connections)
| Label | Action | Works | Duplicates | Essential | Decision | Backend |
|---|---|---|---|---|---|---|
| Search name or @username + Find person | `findForm` | yes | n/a | yes | keep; heading, one field, one button, one privacy line | `/v1/discovery/search`, `/v1/discovery/profile` |
| Prefer members of (optional) | select | yes | n/a | no | move into "More ways to connect > Communities" filter; **keep API field** (hidden when no communities) | `communityId` |
| Everyone on Olora directory | `dirLoad` | yes | search | no | keep below search, collapsed to first screen | `/v1/discover/directory` |
| More ways to find people (fold: Invite, Communities, People near me, needs form) | various | yes | 3 Profile rows | no | **replaced** by the More ways to connect screen | |
| Result cards (`row`, `pcard`, search results) | `openProfile` | yes | three card designs | yes | **one card component** | |
| Is this the person you are looking for? Yes / No | `confirmPerson`, `notPerson` | yes | n/a | yes (impersonation safeguard) | keep | `/v1/discovery/confirm` |
| I know this person / I want an introduction | `directOpen` / `routeSearch` | yes | equal weight, unexplained | yes | **Request introduction** (primary, when a route exists) / **Connect if you know this person** (secondary) | `/v1/search/by-username` |
| Ask (per route) | `ask` | yes | n/a | yes | keep as "Ask {name}" | `POST /v1/introductions` |
| Report impersonation | `go report` | yes | Trust > Safety | yes | keep (quiet) | `/v1/impersonation-reports` |
| Request an introduction to someone outside Olora | `go offnet` | yes | Introduction tab row | no | keep as secondary only in Introduction tab and in "no result" state | `/v1/offnet` |
| Feedback fold on every suggestion (5 links + fewer + reset) | `feedback` | yes | n/a | no | **keep, collapsed behind one quiet "Not for me" menu** | `/v1/discover/feedback` |

### More ways to connect (new secondary destination; no new backend)
Needs-based discovery (`needForm`), Communities (`views.communities`), Nearby and contacts (`views.finding`), Invitations (`views.invites`). Nothing here requests location or contacts until the person presses the specific button inside it (unchanged: `gate()` in network.js).

### Introduction (tab `introductions`)
| Label | Action | Works | Decision | Backend |
|---|---|---|---|---|
| Updates card | `openIntro` | yes | keep, one inbox | `/v1/notifications` |
| Needs your response / In progress / Completed / Declined or expired | filter | yes | keep | `/v1/introductions` |
| Accept request, Decline, Cancel request | `intro` | yes | keep; the one needed action is the first visible control and named by who must answer | state machine untouched |
| Progress tracker | derived | yes | keep (server state) | |
| Did this introduction connect the right people? | `outcome` | yes | keep, accepted only | `/v1/introductions/:id/outcome` |
| Reach someone who is not on Olora yet | `go offnet` | yes | keep, secondary | `/v1/offnet` |
| Find a person (empty state) | `tab search` | yes | keep | |

### Profile (tab `profile`)
Current: 3 groups plus loose rows, 11 destinations. Target groups: **Your profile** (Edit profile incl. optional Skills and interests), **Privacy and trust** (Privacy, Trust and verification, Blocked people), **Account and settings** (Account and security, Settings, Your data), **Help and support**.
| Row | Decision |
|---|---|
| Edit profile | keep |
| Skills and interests | **move into Edit profile** as optional section; row removed from Profile and Settings |
| Communities | **relocate** to More ways to connect (row removed from Profile and Settings) |
| Privacy and safety | rename Privacy |
| Trust and verification | three tabs: Verification, Education, Help |
| Nearby and contacts | **relocate** to More ways to connect; privacy of contact matching stays in Privacy |
| Account, security and passkeys | keep |
| Settings, theme and notifications | keep |
| Invitations | **relocate** to More ways to connect |
| Help and support | keep |
| Blocked people | reachable from Privacy and Trust > Safety (kept) |
| Sign out | keep |
| Staff and administrator tools (staff only) | keep |
| App updates (Settings) | keep |

### Trust Center / Privacy / Safety
Three tabs (Verification, Education, Help); the earlier four-destination layout was folded into them. Changes: evidence wording, "what it does not prove" on every signal, identity check hidden when unavailable, privacy controls regrouped (Who can find me / How my connections can involve me / What others can see). The `showTrustCount` wording is corrected to match the API: viewers see "Has mutually confirmed connections" only while the owner opted in **and** the community signal is active.

### Other screens reviewed (shared system, no feature change)
Sign-in and registration (`signin.js`), onboarding steps, Account and security, Settings, Help, Your data and account, Blocked people, Communities, Invitations, Nearby and contacts, App updates, Staff and moderation. These inherit the new tokens and components. Staff screens are not redesigned.

## Implementation plan
1. **A** Simplify: Home, Connections, Find people, Introduction, Profile, notification copy and prompt placement. Working build after each step.
2. **B** Consolidate `web/styles.css` into one token-driven stylesheet (replaces the six stacked layers).
3. **C** Living Thread refinement (same generator, calmer, off-screen pause, loading state).
4. **D** Orb: modes renamed, selected-person panel, list alternative with the same people and actions. Interaction model, haptics, detents untouched.
5. **E** Discovery: one person card, one primary action, private feedback.
6. **F** Trust Center wording and privacy grouping.
7. **H** Update E2E expectations that name changed labels (never lower thresholds), run all suites, capture screenshots at 320/360/390/430/768/1280.
8. **I** Write `docs/PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md`, refresh outdated UX docs.
