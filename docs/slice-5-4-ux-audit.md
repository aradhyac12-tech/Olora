> **Historical document.** It describes the interface before the 2026-12 redesign (five-row Discover, Journal, Your week, eleven-row Profile). The current interface is described in `docs/PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md` and `docs/design-system.md`. Labels and screen names below may no longer exist.

# Slice 5.4 — UX audit and redesign decisions

Scope: user-journey and interface redesign of the existing Olora web app / Capacitor shell. No framework change, no API-contract change (one additive, privacy-gated change to search results, see engineering report).
**No usability study was run.** Findings below come from reviewing the previous screens and from automated browser journeys, not from observing real users.

## Problems found in the previous version
| Area | Problem | Change |
|---|---|---|
| Discover | Search sat below explanatory content and several hubs; purpose unclear | Heading "Who are you trying to reach?", search field and "Find person" visible without scrolling at 320–430 px and desktop; three plain secondary actions |
| Results | Raw rows with little reason for being listed | Photo/initial, name, @username, affiliation, evidence ("Why listed"), mutual count and route availability only. No follower counts, scores or popularity |
| Identification | Selecting a result could read as verification | Preview asks "Is this the person you are looking for?"; states the answer is the user's own identification and not Olora verification; "I know this person" (connect) and "I want an introduction" are separate |
| Orb | Competed with search | Collapsed under "Your network at a glance", explained in words, text count as the accessible alternative, honours reduced motion |
| Onboarding | Mandatory phone step, long | Welcome → profile → "Would you like people to find you on Olora?" (default private) → skippable network step; progress, Back, resume. Phone is optional later; email confirmation offered as an optional action |
| Connections | Mixed lists | Grouped: Requests waiting for me / People I know / Requests I've sent; ended connections collapsed |
| Introductions | Separate inboxes for network and off-network requests | One inbox: Needs your action / Waiting / Completed / Declined or expired |
| Off-network request | Single dense form | Step-by-step composer with summary and the sentence "The connector decides whether to help. The person you're trying to reach decides whether to join and continue." |
| Profile | Many scattered rows, duplicate privacy locations | Four destinations: Identity & Trust, Privacy, Account & Security, Settings; plus Invitations, Communities, Help and support, Sign out |
| Trust Center | Many sections | Three: Verification, Education, Help. Facts shown separately, never combined into a score |
| Settings | Appearance and privacy in several places | One Settings screen (theme, reduce motion, honest notifications note, data & account); privacy controls live only in Privacy |

## Principles kept
Four tabs only (Discover, Connections, Introductions, Profile). Plain language. No fake verification or controls: notification channels that do not exist are said not to exist. Community membership, contact verification and social-account ownership are not presented as identity or friendship.

## Not done / deliberately deferred
- No real usability testing; no analytics on task success.
- Manage on a connection is an inline expander, not its own detail screen.
- No recent-searches list; no member-invite API; accent colour is still graphite, not a new brand colour.
- Email/push notification preferences are not implemented (UI says so).
- Native Android project and real-device APK behaviour were not exercised in this slice (web shell only; builder replay noted in the engineering report).

Screenshots: `docs/slice-5-4-screens/` (captured by the browser journeys on a clean copy).
