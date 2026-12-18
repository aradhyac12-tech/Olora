> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# University Connect

A reusable way for a member to list their education and, optionally, back it with a university document. First provider: **MyEDU at Osh State University (OshSU)**. It needs no API, login integration, institutional email or reply from the university.

## What was built on (not replaced)
`institutions`, `affiliations`, `staff_roles`, `trust_audit_events`, `verification_events`, the "shown to connected people only" rule, and the existing profile evidence list. Migration `0038_university_connect.sql` adds to them. Verified education is mirrored into `affiliations`, so the existing profile, discovery and Trust Center views show it under their own switches and wording.

## Data model (0038)
Directory: `institutions` (+ local/English/Russian names, country, city, website, provenance, last verified, active), `institution_aliases` (unique after normalisation: no duplicate universities), `institution_campuses/faculties/departments/programmes`.
Providers: `verification_providers`. Database CHECKs force `automated_scraping = false` and `credential_collection = false` for every row, and a `user_authorized_portal_evidence` provider must have no auth or API integration.
Member data: `education_records` (many per person, one visibility switch per field, all off by default), `occupation_records` (separate; the only status is self-declared).
Verification: `verification_sessions`, `affiliation_evidence`, `verification_reviews` (append-only), `verification_appeals`, `evidence_access_log` (append-only).
Migration `0039_discovery_defaults` adds the proof columns, the `evidence_confirmed_two_reviewers_proof` CHECK and the `issuer_verifiable` provider flag, and forbids any provider from claiming signed assertions (not built).
State machine: trigger `wcim_evidence_transition` allows only `portal_evidence_submitted → document_review_pending → document_reviewed → institution_confirmed`, rejection, withdrawal, revocation, expiry, and `rejected → document_review_pending` (upheld appeal). CHECKs make `institution_confirmed` impossible without independent verification, a name match and an expiry, and `document_reviewed` impossible without a recorded reviewer and decision. A ninth status, `withdrawn`, exists for the member's own withdrawal.

## Levels and wording
| Level | Shown as | Means |
|---|---|---|
| self_declared | University listed (self-declared) | Only the member said it. No badge, ever. |
| document_review_pending | Evidence submitted, review pending | No badge. |
| document_reviewed | Document reviewed by OLOra | A person at OLOra looked at a submitted document and the name matched. Not the university's confirmation. |
| institution_confirmed | Institution confirmed | Two different reviewers (the first marked it reviewed, a second confirmed), a **verified OLOra identity** on the account, a written justification, and recorded proof: issuer, evidence reference, where it was verified, signature result, and a method the provider really offers (a PDF signature the reviewer validated with an external tool, or the issuer's own verification page for a provider an operator has marked `issuer_verifiable`). OLOra does not validate signatures or open issuer pages itself; the second reviewer attests it. |
| rejected / expired / revoked | University listed (self-declared) | Claims nothing. Evidence content is destroyed on expiry and revocation. |
Nothing is combined into a score.

## API (all under `/v1/university`)
Member: `GET providers`, `GET institutions?q`, `GET institutions/:id/structure`, `GET me`, `POST education`, `PUT education/:id/visibility`, `DELETE education/:id`, `POST occupation`, `DELETE occupation/:id`, `POST sessions`, `POST sessions/:id/cancel`, `POST evidence` (base64, 9 MB body cap, 6 MiB file cap), `POST evidence/:id/withdraw`, `POST evidence/:id/appeal`, `POST view {username}`, `POST search`.
Reviewer (role `verification_reviewer`): `GET review/cases`, `GET review/cases/:id`, `POST …/assign`, `…/grant`, `…/file`, `…/decision`, `POST review/appeals/:id/decision`.
Administrator: `POST admin/directory`, `GET admin/activity`, `PUT admin/reviewers/:id/suspend`.
Every route is rate-limited; every service method authorises for itself.

## What others can see
`view` and `search` return only fields the owner switched on, only to a connected viewer (`view`) or to anyone eligible to discover the person (`search`), never across a block, a restriction, a suspension or when the person is not discoverable. A filter matches only a field its owner shows. Shared institution, faculty and programme are labelled as such and are never counted as mutual connections; mutual connections count only confirmed, introduction-accepting people and only if the owner allows them.

## Not built (stated plainly)
OCR, QR decoding, PDF signature *validation*, tamper detection beyond structural indicators, malware scanning, a background job queue, key rotation, signed-assertion providers (the interface and replay/expiry checks exist and are tested; no verifier is wired), and a scheduler for `scripts/university-sweep.mjs`. See `MYEDU_VERIFICATION.md` and `UNIVERSITY_VERIFICATION_SECURITY.md`.

## Adding another university or provider
Add the institution and a `verification_providers` row (see `UNIVERSITY_DIRECTORY_DATA.md`). A new integration kind is a new provider class behind `university/provider.ts`; `capabilityOf`/`checkAssertion` show the shape. It must never receive credentials.
