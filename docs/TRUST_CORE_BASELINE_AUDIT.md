# Trust Core baseline audit (2026-12-11)

Scope: read from source, not from documentation. Status words: verified here = read in code or exercised by a PostgreSQL test in this session.

## UI and navigation
- `web/trust.js` renders the Trust Center under Profile (Profile → Verification). Three sections only: Verification, Education, Help. No new tabs. Four primary tabs unchanged.
- Verification section: a step wizard (Username, Email, Mobile number, University) with icon-only red/green badges, then identity, affiliation and community cards. Before this work there was no single list of claims with exact status, method, issuer and dates.
- Staff tools are reached from one "Admin" entry in Profile (`web/staff.js`).

## API routes (all existing)
`GET /v1/trust` (aggregate), `GET /v1/trust/history`, `PUT /v1/trust/privacy`, `/v1/contact/*` (email code), `/v1/contact/phone` (separate phone service), `/v1/identity/*`, `/v1/review/identity/*`, `/v1/affiliations/*`, `/v1/institutions/*`, `/v1/review/affiliations`, `/v1/university/*` (education, evidence, review, admin keys/jobs), `/v1/moderation/*`, `/v1/discovery/profile` (the viewer-authorised projection). No second trust API family was added.

## State machines
- Identity (`identity.ts`): `none/rejected/revoked/expired/withdrawn → requested → in_review → needs_info → verified`; reject, revoke, expire, appeal_upheld (re-opens review, never verifies). Pure table `identityNext`. Three required checks; 24-month validity; 7-day reapply cooldown; lazy expiry on every read.
- Affiliation: pending → verified/rejected/revoked/expired/withdrawn; methods institution_email, institution_invite, admin_confirmation, manual_review; lazy expiry on read.
- Education levels (`university/service.ts`): self_declared, portal_evidence_submitted, document_review_pending, document_reviewed, institution_confirmed, rejected, expired, revoked. institution_confirmed needs a second, different reviewer.
- Contact: email OTP (hashed, single-use, cooldown, attempt cap). Phone is a separate service (`admin/contacts.ts`).

## Reviewer permissions
Roles: admin, moderator, identity_reviewer, analyst, verification_reviewer (`common.ts`). Role checks inside each transaction; a non-holder gets NOT_FOUND. Self-review is refused (tested in `trust.identity`). Appeals are decided by someone other than the original decider (`moderation/review.ts` header, tested in `trust.moderation`).

## Privacy and projections
Public projection is `DiscoveryService.card` (`discovery/service.ts`): contact and identity badges only when the owner enabled them AND the check is currently valid AND the verified name equals the display name; affiliations only if verified, unexpired, visible AND the institution is approved (suspension hides them); the profile stays locked to name/picture/username/chosen badges until connected. Search and recommendation paths reuse the same visibility columns.

## Evidence
Encrypted at rest with a key ring, quarantined, scanned (clamd adapter), single-use download grants, reviewer grants, retention jobs. Migrations 0044–0046 add scan metadata, claim guard and the `olora_scan_worker` role. 76 migration files in `database/migrations`.

## Duplicates and inconsistencies found
1. `ContactStatus.phone = { supported: false }` in `contact.ts` is stale: phone verification exists in `OwnContactService`. Resolved by integrating the phone status into `/v1/trust` claims; the stale field is left in place (removing it would change a contract) and is documented here.
2. `findableByName` and `discoverable` are the same column; `showTrustCount` is the community-count flag. Left as is.
3. Before this work `/v1/trust` did not include phone or education. Now it does, through `claims`.
4. No separate "public profile preview" existed; the owner now sees a preview built from the same state.

## Deployment dependencies and limits
`IDENTITY_MANUAL_REVIEW` defaults to false deliberately: it needs trained reviewers, a written procedure, conflict checks and independent appeals (`docs/identity-and-trust.md`). It must not be switched on automatically. Evidence upload needs `EVIDENCE_ENCRYPTION_KEY`, `EVIDENCE_SCANNER=clamd` with a real ClamAV, migrations 0044–0046, a `verification_reviewer` role, a non-owner app login and a separate `SCAN_DATABASE_URL`. None of this was verified against a hosted environment (see `PHASE4_2_FINAL_REPORT.md` §5).

## Tests found
Existing PostgreSQL suites: trust.identity, trust.moderation, trust.evidence(+privacy), trust.growth, trust.photo, university.* (integration, hierarchy, reasons, rotation, scan, scanclaim, scanmeta, scanroles). Browser journeys: trust, admin, a11y, a11y2, university.
