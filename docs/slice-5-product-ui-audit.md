# Olora — Slice 5 Product, UI and Reliability Audit

Date: 2026-11-28
Baseline: `olora-username-fixed-v2.zip`
Scope: source review and frontend redesign; no production credentials or live database were accessed.

## Delivered in this update

### Product and interface
- Replaced the old evergreen palette with a porcelain / graphite / signal-blue system. Light and dark themes follow the operating-system preference.
- Reworked typography, spacing, surfaces, focus states, buttons, form controls, status pills, responsive layouts and reduced-motion behavior.
- Rebranded the SVG app mark to graphite with a signal-blue node.
- Rebuilt the primary navigation into four destinations: Discover, Connections, Introductions and Profile.
- Separated introduction activity from discovery instead of burying the inbox at the bottom of the Find screen.
- Replaced the discovery photograph with a lightweight original connection-atlas graphic; no hero photography or remote image dependency.
- Kept the existing vanilla JavaScript frontend and backend API contracts.

### Functional behavior retained
- Email registration/login and Supabase PKCE Google sign-in.
- Username onboarding and availability checks.
- Discoverable-by-username lookup and trusted route search.
- Mutual connection confirmation, decline, revoke and per-connection introduction permission.
- Introduction request state transitions and deep-link handling.
- Profile editing, privacy controls, blocks, reports, export and account deletion.

## Audit findings and remaining risks

### P1 — Resolve before a public launch
1. **Database TLS certificate verification is disabled in the Render blueprint.** `DATABASE_SSL=no-verify` encrypts traffic but does not authenticate the database certificate. Prefer `DATABASE_SSL=verify` with the correct Supabase CA configured through `NODE_EXTRA_CA_CERTS`, after validating the exact pooler certificate chain in the deployed runtime. Do not flip this blindly; it can prevent the API from starting.
2. **Session bearer tokens are stored in browser localStorage.** The current strict CSP and escaped dynamic text reduce XSS exposure, but localStorage tokens remain readable to any successful script injection. A stronger future architecture is a same-origin backend-for-frontend with Secure, HttpOnly, SameSite cookies, or a carefully designed short-lived in-memory access-token flow.
3. **Rate limiting is process-local.** It is useful for a single instance, but counters do not coordinate across multiple Render instances and reset on restart. Move IP/user throttles to a shared store (for example Redis or a DB-backed atomic limiter) before horizontal scaling.
4. **No production-grade delivery channel is included for invitations.** The app currently relies on in-app discovery and deep links; email/push delivery, retry policy and delivery observability remain separate work.
5. **Avatar URLs are external user-controlled HTTPS URLs.** They are validated client-side for scheme and obvious local/IP forms, but the browser still contacts the host. A privacy-preserving image proxy or controlled upload pipeline is preferable before broad public use.

### P2 — Product and operational improvements
1. Username and people discovery can reveal whether a handle exists when a profile is discoverable. Existing throttling and failed-lookup lockouts mitigate enumeration, but monitoring and abuse review are still needed.
2. Instagram support is optional and depends on Meta app configuration and eligible Business/Creator accounts. It is not a general Instagram follower graph and must not be marketed as one.
3. The app's current UI has no live browser E2E proof in this run. Validate sign-up, OAuth callback, all four tabs, connection confirmation, intro transitions, export and delete in a real browser and Android WebView.
4. The current backend is not modified in this UI-focused slice. Database migrations and transactional graph logic are preserved as supplied; production migration state was not inspected.
5. Add operational alerts for readiness failures, OAuth failures, elevated 429 rates, report volume and database pool exhaustion.

## Validation performed

- `node --check web/app.js`: PASS.
- `node scripts/build-web.mjs`: PASS; static web build generated successfully.
- Unit suite under Node 22.16 with `--experimental-strip-types`: 82 tests passed; 3 test files could not load because the interrupted dependency install left `fastify` and `zod` unavailable.
- `npm test` without the strip-types flag: BLOCKED by the local runtime being Node 22.16.0, below the repository's declared Node >=22.18 requirement.
- `npm run typecheck`: BLOCKED because `@types/node` was not installed in the interrupted dependency installation.
- PostgreSQL migration/integration tests: NOT RUN (no test PostgreSQL service).
- Playwright browser E2E: NOT RUN (browser/runtime not installed).
- Android build / device validation: NOT RUN.

The partial `npm ci` was interrupted by the execution environment time limit. Do not interpret the missing dependency failures as application test failures, and do not treat the 82 passing unit tests as a complete green suite.

## Suggested next milestone

**Slice 5.1 — Release hardening:** finish clean dependency installation on Node 22.18+, pass typecheck and all 116 unit tests, run PostgreSQL migration and PGStore suites, run Playwright E2E, then validate Android OAuth/deep links and production TLS verification. After those gates, address distributed rate limiting and token storage.


## Follow-up: Identity & Trust Foundation
- Retired the Instagram OAuth verification UI and removed its Render environment-variable requirement. Historical code/migrations are retained only where needed for safe upgrades; no Instagram verification is advertised or enabled in the current product.
- Added an opt-in public count of mutually confirmed Olora relationships. The count is explicitly described as a community-network signal, not proof of legal identity or Instagram ownership.
- Added a device-local appearance preference (system/light/dark).
- Replaced the discovery hero photo with a CSS connection graph and removed bundled editorial photos.
