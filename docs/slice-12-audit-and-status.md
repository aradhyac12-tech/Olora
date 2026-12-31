> **Historical document.** It describes the interface before the 2026-12 redesign (five-row Discover, Journal, Your week, eleven-row Profile). The current interface is described in `docs/PRODUCT_SIMPLIFICATION_AND_UX_REDESIGN.md` and `docs/design-system.md`. Labels and screen names below may no longer exist.

# Slice 12 — audit findings and status (phase 1 delivered)

Every finding below was checked in the source. "Fixed" means changed and tested in this slice.

## Verified findings
| # | Pri | Finding | Where | Status |
|---|---|---|---|---|
| 1 | P1 | Suggestions took the 300 **newest** accounts (`ORDER BY u.created_at DESC LIMIT 300`) and scored only those, so a relevant older member was never considered once 300 newer findable accounts existed. | `apps/api/src/discovery/opportunities.ts` `people()` | **Fixed.** Candidates now require a real signal (confirmed path, shared community, shared interest, a published offer matching what you said you want to meet, or a term hit) and are ordered by relevance in SQL. Test: `recommendations.integration.test.ts` (320 newer accounts). |
| 2 | P2 | No memory of what was shown or dismissed; the same people repeat. | same | **Fixed.** `recommendation_exposure` (ties go to least recently shown) and `recommendation_dismissals` (90-day "Not for me", private). Migration 0029 + RLS file 0024. |
| 3 | P2 | No diversity: one kind of reason could fill the list. | same | **Fixed.** At most 4 per reason kind or per community in the 12 shown, then the rest fill any gap. |
| 4 | P0/P1 | Session token is kept in `localStorage` and sent as a bearer header (`web/app.js` `save`/`KEY`). Server side it is stored hashed with a 30-day lifetime (`auth/service.ts`). | web/app.js, auth/service.ts | **Open.** Cookie sessions need a same-site API origin and CSRF design (see `docs/release-security-plan.md` §1). Not changed: it cannot be verified without staging. |
| 5 | P1 | Database TLS: default `DATABASE_SSL=auto`; the documented Supabase setting is `no-verify` (encrypted, certificate unchecked). | `apps/api/src/server/dbConfig.ts` | **Open.** Needs Supabase CA on Render (plan §2). |
| 6 | P1 | Phone push did not exist (notifications only on app open). | `web/app.js` `devNotify` | **Fixed in 5.10** (FCM). Still missing: per-category preferences, quiet hours, delivery-status table. |
| 7 | P2 | The relationship history had no screen. | — | **Fixed.** Relationship Journal is derived from the existing rows (`wcim_trusted_relationships.confirmed_at`, `introduction_requests`, `community_members.joined_at`) so no second event table exists to drift, and nothing can be invented. Private; own side only; 30 per page. |
| 8 | P2 | Home Living Thread was a single line. | `web/app.js` `thread()` | **Improved.** Fine layered hairlines (per your wave reference), more layers with more confirmed connections (max 11), slow out-of-step drift, still under reduced motion. |
| 9 | P2 | OTA prompt was a thin banner with no progress or failure detail. | `web/update.js` | **Improved.** Calm update card (Restart / Later), download progress, optional "what changed" line (`OTA_NOTES` at build), one-time "up to date" after an update, offline vs failed wording. |

## Not done in this phase (with the next action)
- **Orb exploration modes** (Introduction Paths, Shared Circles, New Connections, History) and the selected-person panel: P1, next: add a mode control in `connectionsTab()` and mode-aware `myOrb()`; paths must use `wcim_trusted_relationships` only and never imply consent.
- **Orb list alternative / screen-reader labels:** P1, next: render the connections list beside the canvas as the accessible equivalent.
- **Discover restructure and collections:** P1, next: group the seven entry points; add collections only where real candidates exist.
- **Weekly Connection Brief** (upgrade of Your week): P2, next: build on `week()` with deterministic UTC week boundaries and links.
- **Notification categories, quiet hours, delivery status:** P2, next: `notification_settings` table + dispatch filter.
- **Analytics and retention (D1/D7/D30):** P2, next: reuse `metric_daily`; define cohorts with minimum size.
- **Cookie sessions, verified DB TLS, RLS audit on the live project:** P0/P1, see plan.

## OTA: automatic "what's new" and APK version handling
- Each published manifest now carries `files` (short fingerprint per web file). A running app records the fingerprints of the version it is on and, when a newer one arrives, names the areas that changed ("Updated: Connections, Discover and your journal."). `OTA_NOTES` still overrides it; with no baseline yet it says "Fixes and improvements." Nothing is invented: the areas come from files that really differ.
- The installed APK's version and build number are read from the phone (`App.getInfo`) and shown in Settings > App updates. `MIN_APK_BUILD` (build time) marks an update that older APKs cannot take: it is not downloaded and the person is offered the new app. `LATEST_APK_BUILD` + `ANDROID_APK_URL` give an optional "newer app available" card. Without `MIN_APK_BUILD` behaviour is as before (missing native plugins still require a new APK).
- Orb modes (Everyone / New / History) and the briefing-style Your week (plain sentences with an action each, only what happened) were added after phase 1. Still open: Shared Circles and Introduction Paths orb modes (need a permitted-path endpoint).
- Front page (signed out) redesigned after a short review of current sign-up/landing guidance: one clear promise in under ten words, one primary action with the form next to it, trust cues placed beside the form, editorial type and whitespace, no heavy images (a static layered-line ribbon, still under reduced motion). Home's Living Thread uses the same ribbon, 7-15 layers by confirmed connections.
