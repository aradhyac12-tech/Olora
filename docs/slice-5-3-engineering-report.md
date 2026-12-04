# Slice 5.3 engineering report: Trust & Identity Center and Network Growth Engine

Date: 2026-11-30

## Status

**Milestone: INCOMPLETE for release.** The Slice 5.3 acceptance criteria are implemented and pass locally. The milestone is not closed because:

1. **Slice 5.2 is not in the supplied source.** There is no cookie session or CSRF code; the web app keeps a bearer token in localStorage. The new routes use the existing bearer authentication. Nothing from 5.2 was bypassed, because none exists. It must be built, and cover these routes, before production.
2. Nothing has run against real Supabase, Render, an email provider, GitHub Actions or an Android device.

| Use | Suitable? |
|---|---|
| Local testing | Yes |
| Closed university pilot | Not yet. Needs migrations 0011 to 0014, an email provider, two staff accounts, a contact address, verified database TLS, a staging run, and an explicit decision to accept (or first close) the Slice 5.2 gap |
| Production | No |

## Source and baseline

The one archive supplied (`olora-identity-trust-ui-updated.zip`) was used. Neither `olora-slice-5-2-secure-sessions.zip` nor `olora-slice-5-1.zip` was provided.

Baseline on the untouched code:

| Check | Result |
|---|---|
| Typecheck | **Failed**, 1 error (`instagramAvailable` in `main.ts`) |
| Unit tests | 117/117 |
| Database migration tests | Passed |
| PostgreSQL tests | 98/98 |
| Web build | Passed |
| Browser test | **Failed**: the runner omitted migration 0010, and the test expected the old "Find" tab and an Instagram section |

Defects found in the baseline UI, now fixed and covered by the browser test: **Save profile**, the **privacy switches**, **remove external profile** and **Download my data** had no handlers and did nothing.

## What was built

| Area | Implemented |
|---|---|
| Trust Center | Under Profile: overview, contact, identity, affiliation, community, history, report, privacy, decisions. Four separate dimensions, no combined score |
| Contact | Email one-time code: hashed, expiring, cooldown, daily and attempt limits, single use |
| Identity | Manual-review workflow with states, reasons, history, appeal, revocation, expiry; provider interface; no document storage |
| Affiliation | Staff-managed institution directory; email, invitation, institution-admin and manual methods; labels that state what was checked; expiry |
| Community confirmation | Yes/no signal from mutually confirmed eligible edges with minimum counterpart age and verified email |
| Authenticity and discovery | Consented evidence, similar-name notice, explicit "right person?" confirmation; opt-in name search with explained, non-popularity ordering |
| Impersonation and moderation | Report, replies, queue, notes, actions, restrictions enforced in the API and database, appeals by a second person, append-only audit |
| Off-network introductions | Connector consent, private one-time link, invitee choice (including refusal without an account), then the unchanged introduction state machine |
| Growth | Revocable invitation links, communities with approval, join methods and administrator appointment, onboarding from real data, empty states, aggregate pilot dashboard |
| Operations | PostgreSQL-backed rate limits, retention job, export and deletion, operator role script |

Database: `0011_trust_network.sql` (with local rollback and constraint tests) and `supabase/0012_enable_rls_slice53.sql`. Contracts: `slice-5-3-api.md`.

## Changes to existing behaviour

- A declined introduction cannot be re-requested for 30 days.
- Suspended accounts no longer count in the trusted-graph view.
- Username lookup returns a yes/no `communityConfirmed` instead of the `communityConnections` count; one existing test was updated for this.
- Registration, login and search also use shared database rate limits.
- `/readyz` now requires the 0011 tables.
- Browser tests were rewritten around the current UI; the outdated Instagram assertion was removed.

## Security findings fixed during this work

| Finding | Origin |
|---|---|
| Percent-encoded paths skipped sign-in (confirmed: `/%761/me` answered 200 without a token). The same flaw would have bypassed the new restrictions and shared rate limits | Sign-in check predates this slice |
| Trusted-relationship view readable through the Supabase Data API with owner rights (fixed by 0012; **apply it to the live project**) | Predates this slice. Established from the SQL and tested locally; the live project was not inspected |
| A declined introduction could be repeated immediately | Predates this slice |
| An invitation link stayed live after a block between requester and connector | This slice |
| A percentage could reveal a suppressed small count | This slice |
| Deleting an invited member's account left their typed name in the off-network request, and export omitted that they had been invited | This slice |
| The role script ignored `DATABASE_SSL` | This slice |

## Interface redesign (added after Slice 5.3)

- New stylesheet using token values from the neutral theme of Astryx; Astryx itself is not a dependency. See `docs/design-system.md` and `THIRD_PARTY_NOTICES.md`.
- Self-hosted Figtree font; sidebar from 900px, icon tab bar below; one title per page; search now sits above the getting-started checklist.
- API behaviour is unchanged by the redesign. Existing browser tests pass without edits to their selectors.
- Screens were reviewed by eye in light and dark at 320, 390 and 1280. This was a sample of screens, not all of them; staff screens were not reviewed in dark mode.

## Later changes (after Slice 5.3)

- Terms of Service page (`web/terms.html`). It is a draft and has not had legal review.
- Photo upload from device storage replaces the picture-link field (migration 0013, RLS file 0014).
- Move-and-zoom screen for positioning the photo in its circle; pictures are decoded without relying on the file type the phone reports.
- Layout reorganised: the Profile tab is a summary and menu with separate settings screens; compact connection list with a Manage control; search bar on Discover; shorter onboarding.
- Connection orb (`web/orb.js`): a rotatable canvas view of your confirmed connections, and of the paths from you to a looked-up person. It uses only data those screens already receive. The mutual count is the number of connectors who can introduce you (the route search returns at most 10), not every shared contact. People two or more steps away are drawn as unnamed dots. With 48 people drawn, desktop Chromium slowed four times kept 60 frames a second; no real phone was measured.
- Public home page in `web/index.html`, readable without signing in or JavaScript, with a description, how Google data is used and policy links; the privacy policy gained a Google user data section.
- Phase 1 (access and trust): password sign-up off by default in production; a server-enforced terms and 18+ screen; an in-app updates list with tab badges, checked every minute while the app is open and when it returns to the front; an optional grievance officer section on the legal pages; migration 0015, RLS file 0016. Not included: email or push notifications, secure sessions (Slice 5.2), email verification and password reset.

## Test results (final source)

Environment: Node 22.23.5, PostgreSQL 16.15, Chromium via Playwright, Linux.

| Suite | Command | Result |
|---|---|---|
| Strict typecheck | `npm run typecheck` | Passed |
| Unit | `npm test` | 130/130, 0 skipped (baseline 117) |
| Migrations, constraints, rollback, re-apply, RLS file | `npm run test:db` | Passed |
| PostgreSQL integration (real Fastify for Slice 5.3) | `npm run test:pgstore` | 148/148, 0 skipped (baseline 98) |
| Browser: relationships, trust, orb, notices, speed and polish journeys, widths 320/390/1280 | `npm run test:e2e` | All six passed (baseline failed) |
| Web build | `npm run build` | Passed, with a warning that `CONTACT_EMAIL` is unset |

The browser journeys use the real API and database, with a mailer that captures messages in place of delivery. Frontend coverage is these browser journeys; there are no separate frontend unit tests. Keyboard testing is a basic open-and-navigate path, and control labels are checked automatically.

A browser run on a clean copy failed on keyboard focus: a redraw after late data moved focus off the screen heading. This is fixed and now has an explicit check. An earlier uncaptured failure may have had the same cause, but that was not confirmed.

### Not run

- Real Supabase (including 0011 to 0014), Render, Resend delivery, Google sign-in against Google
- GitHub Actions (workflow minimums updated, never executed)
- Docker `postgres:16-alpine`; Supabase's PostgreSQL version
- Android/Capacitor build, device, deep links, haptics and the Back button (tested against stand-ins)
- Load, soak and rate-limit-under-attack testing
- Screen-reader audit; Safari and Firefox
- Independent security review

## Acceptance criteria

| Criterion | Local result |
|---|---|
| Verification states are distinguishable | Met |
| Users see why a profile matches | Met |
| Impersonation can be reported, reviewed and appealed | Met |
| Off-network introduction works | Met, with the invitee's consent and discoverability as preconditions |
| Connectors control participation; non-members control joining | Met |
| Invitations are secure, expiring, revocable | Met |
| Membership creates no relationship | Met |
| Analytics are accurate | Met on test data (selected counts and a percentage compared with the database; suppression tested). Not checked on pilot data |
| Community administrators | Met: appoint a listed member, step down, last-admin protection |
| Existing graph and introduction behaviour intact | Existing tests pass, with the behaviour changes listed above |
| Security and privacy tests pass | Met locally |

## Needs external configuration

| Feature | Needs | Until then |
|---|---|---|
| Contact and institutional-email verification | `MAIL_PROVIDER=resend`, key, verified sender | The app says delivery is unavailable |
| Identity checks | Trained reviewers and procedure, then `IDENTITY_MANUAL_REVIEW=true`; no automated provider adapter exists | Shown as unavailable |
| Phone verification, email/SMS invitations | Not implemented | Links are copied or shared by the person |
| Institutions and communities | Staff must create or approve real ones; none are seeded | Empty states |

## Deployment

See `SETUP.md` ("Existing database: Slice 5.3"), `database-setup.md` and `env-vars.md`. Order: back up, 0011, 0012, 0013, 0014, API, web, grant staff roles.

## Remaining limitations

`known-limitations-and-next-milestone.md` and `threat-model.md`. The most important: Sybil accounts can still earn the community signal; registration reveals whether an email exists; declined connection requests can be re-sent within quotas; retention pauses while the host sleeps.
