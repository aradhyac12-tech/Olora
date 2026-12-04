# Olora Slice 4.7 — Product reliability and security hardening

## Scope delivered

This is a focused implementation pass on the existing Slice 4.6 project. It improves client-side request isolation, asynchronous view correctness, OAuth callback validation, form-state handling, and deployment runtime pinning. It deliberately preserves the existing Fastify, PostgreSQL, graph, social-service, and vanilla-JavaScript architecture.

### Frontend changes

- Replaced the single application-wide busy flag with keyed pending operations. Authentication, search, introduction composition, invitation creation, profile updates, exports, account deletion, and individual relationship actions no longer unnecessarily block unrelated screens.
- Added per-resource request generations. A stale connection/profile/invitation/intro list response cannot overwrite a newer refresh after navigation or a retry.
- Added an invitation-preview generation guard so a late response for an older invitation cannot replace the preview of a newly opened invitation.
- Kept form drafts after failed requests and clear relevant drafts only after successful mutations. Password fields are intentionally excluded from the in-memory draft store and are not restored after a render.
- Added operation-specific duplicate-submit guards and disabled states for the primary introduction and connection actions.
- Made failure toasts use an assertive announcement and success toasts polite status announcements.
- Improved user-facing explanation of connector/recipient consent, trusted connection requirements, permission revocation, and blocking behavior.
- Added a stricter frontend avatar URL check: HTTPS only, no embedded credentials, no local hostnames, and no IP-literal hosts. The API remains the authoritative validation boundary.

### OAuth hardening

- OAuth `state` is now included in the redirect URI for both browser and native callback flows.
- Callback processing now requires an exact state match. A missing state is rejected rather than silently accepted.
- PKCE remains enabled and the existing Supabase exchange flow is retained.

### Deployment/runtime

- Pinned GitHub Actions and Render to Node.js `22.18.0`, matching the repository's declared `engines.node >=22.18` requirement.
- No database migration was needed.

## Security findings and remaining risks

| Finding | Severity | Status |
|---|---|---|
| OAuth callback accepted a missing state parameter | High | Fixed in frontend callback validation; browser and native device E2E still required |
| Bearer session token is stored in `localStorage` | High | Open. A safe migration needs a deliberate HttpOnly-cookie design for web and secure platform storage for Capacitor; not partially implemented |
| Render database connection uses `DATABASE_SSL=no-verify` | High | Open. Traffic is encrypted, but the database certificate is not authenticated. Configure a trusted Supabase CA / verified TLS path before treating production DB transport as fully hardened |
| Rate limiter is in-process | Medium | Open. Database-backed quotas remain the cross-instance ceiling; per-minute counters multiply across instances |
| Remote HTTPS avatars can make third-party requests from clients | Medium | Partially mitigated by strict URL filtering and `referrerpolicy=no-referrer`; consider a controlled image proxy or a same-origin-only policy |
| No outbox delivery worker for email/push | Product gap | Open; Slice 5 |
| Android intent filters and app launch behavior | Verification gap | Open. This source archive contains no generated `android/` platform project or AndroidManifest.xml, so native manifest changes/device validation cannot be truthfully claimed here |
| Moderation UI for reports | Product gap | Open; Slice 5.5 |

The application continues to enforce trusted-edge semantics on the server/database. A frontend change does not grant trust or bypass mutual confirmation, consent, expiry, revocation, or blocking.

## Verification actually performed

| Check | Result | Notes |
|---|---|---|
| `node --check web/app.js` | PASSED | JavaScript syntax check |
| `node scripts/build-web.mjs` | PASSED | Generated `dist/` and runtime config |
| `npm ci` | BLOCKED | Installation did not complete before the environment timeout |
| `npm run typecheck` | BLOCKED | `@types/node` unavailable because dependency installation did not complete |
| `npm test` | BLOCKED | Runtime Node 22.16.0 is below the project minimum; direct `.ts` test loading failed with `ERR_UNKNOWN_FILE_EXTENSION` |
| `node --experimental-strip-types --test` (7 dependency-light test files) | PASSED: 82/82 | The OAuth service, graph engine/reference, introduction state machine/logger, and search service suites passed |
| `node --experimental-strip-types --test apps/api/tests/*.test.ts` (full set) | PARTIAL: 82 passed, 3 failed | `db.diagnostics`, `server`, and `social.unit` could not load because `fastify` / `zod` were unavailable; no test skips were reported as passes |
| `npm run test:db` | NOT RUN | No `psql` and no running PostgreSQL test container |
| `npm run test:pgstore` | NOT RUN | `psql` unavailable |
| `npm run test:e2e` | NOT RUN | PostgreSQL client unavailable; Playwright package/browser unavailable |
| Android device/deep-link test | NOT RUN | No Android platform project/device attached to this execution environment |
| Visual screenshot review at requested viewports | NOT RUN | Browser tooling unavailable; no screenshots are claimed |

## Remaining release gates

1. Run `npm ci` under Node 22.18.0 or newer, then run the complete typecheck and unit suite.
2. Run PostgreSQL migration and GraphStore tests against PostgreSQL 16.
3. Install Playwright Chromium and complete browser E2E for registration, search, introduction, connection confirmation, block/report, logout, and expired links.
4. Validate OAuth state handling in an actual browser and Capacitor Android app.
5. Migrate browser session storage to an HttpOnly secure cookie only after backend CSRF/origin design is complete; use Android Keystore-backed storage for native tokens.
6. Replace `no-verify` database TLS with certificate-verified TLS.
7. Add a durable outbox worker and notification provider in Slice 5.

## Explicit non-claims

This is not a full production-readiness sign-off. No live Supabase/Render, PostgreSQL integration, browser E2E, Android device, load test, or visual regression run was completed in this environment.
