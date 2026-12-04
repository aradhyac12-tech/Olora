# Current limitations (Slice 5.3, 2026-11-30)

Full detail and test evidence: `slice-5-3-engineering-report.md`. The older notes below are history; where they differ, this section wins.

- **Slice 5.2 (secure cookie sessions and CSRF) is not in this codebase.** The web app still keeps a bearer token in localStorage. This blocks a production release.
- No email is sent until a provider is configured; the Resend adapter has only been tested against a fake. Phone verification does not exist.
- No identity provider. Manual review is off by default.
- The community signal can be gamed by someone running several accounts.
- Olora cannot know who knows a non-member; the requester chooses a connector. The introduction proceeds only after the invited person chooses to be findable and accept introductions, and both connections are confirmed.
- Community administrators cannot demote each other, and only listed members can be appointed. If a community's only administrator deletes their account, it is left without one; staff can suspend it but cannot assign a new administrator in the app.
- Impersonation reports by username work only for findable accounts; otherwise report from a connection.
- Invitations are delivered by copy or the device share sheet. `olora://join/<token>` is not registered or tested in a native app.
- Name search computes routes per candidate (up to 30); not load-tested.
- Registration still reveals whether an email is registered (`EMAIL_TAKEN`), a pre-existing behaviour.
- A declined connection request can be sent again (pre-existing, tested behaviour); quotas and blocking are the controls.
- Retention runs inside the API process, so a sleeping host delays it.
- Not run: real Supabase, Render, email delivery, GitHub Actions, Android build or device, load test, screen-reader audit, external security review.

## Next milestone
1. Slice 5.2: HttpOnly cookie sessions with CSRF protection, covering the new routes.
2. Configure email delivery and exercise it end to end; verified database TLS.
3. Reviewer procedures, a second admin, and a small staging pilot.
4. Native deep links; notifications for pending connector and review actions.

---

# Known limitations (Slice 4)

> Update (follow-up session): items 1-3 below were resolved with network access - Fastify glue, real `pg`, and the regenerated lockfile now run green (unit 114/114, PG 88/88, db tests PASSED). One regression was found and fixed (login 403 -> 401). Items 4+ remain.

1. **Fastify glue not executed here.** The build sandbox had no network, so `fastify` and `@fastify/rate-limit` were not installed. `server/app.ts` registration, `server.test.ts`, `db.diagnostics.test.ts` and `server.integration.test.ts` could **not** run in this environment (they fail with `ERR_MODULE_NOT_FOUND`, not skipped). The same route table was exercised through a `node:http` adapter and the browser. CI (`npm ci`, real Fastify) must be the first full run; expect to fix typing details in `app.ts` if any.
2. **Lockfile.** `zod` and `playwright` were added to package.json; `package-lock.json` must be regenerated with `npm install` (it was already out of sync before this slice; CI uses `npm ci`). `render.yaml` uses `npm install` for that reason.
3. **PostgreSQL test client.** Real-PG tests ran through a minimal wire-protocol client (`tests/support/miniPg.ts`) plus a local, untracked `node_modules/pg` shim because `pg` could not be installed. CI uses real `pg`. The shim is not shipped.
4. **Rate limiter is per process.** Fine for one Render instance; with several, DB quotas remain the ceiling but per-minute limits multiply.
5. **Single-process housekeeping.** Expiry sweep is a 10-minute timer; reads already treat overdue pending relationships as ended.
6. **No email/push delivery** of connection requests; the other person sees them in the app.
7. **Only Instagram is verified**, via Meta's official OAuth, which supports Business/Creator accounts only (personal accounts cannot be verified). Other handles are self-declared and labelled so. Not tested against real Meta here.
8. **Reports** are stored only; there is no moderation UI.
9. **Native app links.** `olora://instagram?status=` is handled in app.js; the Android intent filter was not changed or tested.
10. **Not run:** real Render/Supabase, device/APK, Supabase PG17, GitHub Actions, load/soak testing, accessibility audit beyond keyboard/labels.
11. Hard-delete of an account removes audit rows that reference it (privacy over forensics).

# Next milestone (suggested)
1. Run CI, regenerate the lockfile, fix any Fastify typing issues.
2. Invitation delivery (email/share-sheet + deep-link intent filters) and push for pending confirmations.
3. Introduction UX: show the confirmed chain, connector-side consent copy, notifications from the outbox.
4. Moderation tooling for reports; shared (Redis/DB) rate limiter.
5. Optional verified external identities via real OAuth, only where the provider supports it.


## Slice 4.7 update

The client now uses keyed pending operations, ignores stale resource/preview responses, preserves non-password drafts across failed requests, and requires exact OAuth state matching for browser and native callbacks. Deployment workflows are pinned to Node 22.18.0. Remaining release gates are documented in `slice-4-7-report.md`; notably localStorage bearer-token storage, unverified database TLS, native Android manifest/device verification, distributed rate limiting, and notification delivery remain open.


## Identity system update (2026-11-29)
The Instagram OAuth verification feature has been retired from the product. Do not configure INSTAGRAM_APP_ID, INSTAGRAM_APP_SECRET, INSTAGRAM_CONFIG_ID or INSTAGRAM_REDIRECT_URI. Legacy database migration history is retained for upgrade safety; no current user-facing Instagram verification is offered. Olora trust signals are based only on mutually confirmed Olora relationships and are not legal identity verification.


## Identity update
Instagram OAuth verification has been retired. The current identity model intentionally does not display an Instagram-verified badge. See `docs/identity-and-trust.md` for the distinction between account ownership, community connections and legal identity.
