# Identity verification, legal name and 18+

Inside Trust Core, Profile > Verification > "Verify your identity". No document is uploaded and there is no fifth tab.

## Three separate results (never merged)
1. **Input validated**: format, calendar and expiry checks passed on our side. Proves nothing about the person.
2. **Identity independently verified**: an authorised provider returned a signed, fresh, unreplayed result that matches the entered legal name and date of birth.
3. **18+ confirmed**: the provider-confirmed date of birth gives 18 or more completed years (UTC). The server decides; the client never sends "verified".

## What is operational here
- Operational: date and 18+ logic, legal-name matching (exact / potential / mismatch), passport format checks for 13 countries plus a generic rule, expiry, MRZ ICAO 9303 check digits, duplicate detection (keyed HMAC), consent, state machine, signed-result callback (Ed25519, nonce replay protection, state binding, 10 min freshness), retention.
- **No real provider is connected.** With no provider, a passport attempt ends in `format_validated_identity_unverified`: no badge, nothing sent anywhere.
- Aadhaar and PAN are `unavailable`. Aadhaar offline e-KYC signature verification and the official PAN route are NOT implemented and need UIDAI / Income Tax Department authorisation.
- Country passport formats are best effort. A format check never proves authenticity.

## Provider contract (v1, defined by OLOra)
POST `/v1/idv/callback` with the fields: v, provider, attempt, state, nonce, issuedAt, outcome, credentialType, given, family, dob, credentialValid, and `signature` (Ed25519 over the canonical JSON of those fields, key order sorted). The state value is the one OLOra put in the redirect URL. Results older than 600 s, replayed nonces or wrong signatures are rejected. Replays of the same attempt are idempotent.

## Environment
`IDV_FINGERPRINT_KEY` (hex, 32+ bytes; back it up, losing it breaks duplicate detection), `IDV_<PASSPORT|AADHAAR|PAN>_PROVIDER`, `_PUBLIC_KEY` (Ed25519 PEM), `_START_URL` (https), `IDV_INDIA_DATA_ASSESSMENT_DONE=true` (required before Aadhaar/PAN). Also needs `EVIDENCE_ENCRYPTION_KEY` (entered details are sealed with AES-256-GCM while a check is pending).

## States
not_started, details_submitted, provider_pending, provider_unavailable, format_validated_identity_unverified, identity_verified, identity_mismatch, age_ineligible, verification_failed, re_verification_required, revoked (plus needs_review and cancelled). All fail closed.

## Data kept
Verified: provider legal name (self only), credential type, last 4 characters, HMAC fingerprint, result time. Never: credential number, document image, Aadhaar number, biometrics. Entered name and date of birth are wiped when a check ends. Unverified attempts are deleted after 90 days. Others never see legal name, date of birth or number. University affiliation is separate.

## Legal notes (not legal advice; the operator must confirm)
- Kyrgyz Law on Personal Information: identity data is personal data; consent is recorded (`consent_at`, version v1); the operator must register/notify as required and honour correction and deletion.
- India: using Aadhaar or PAN, or sending data of Indian residents to a provider abroad, needs authorisation and a cross-border assessment. Set `IDV_INDIA_DATA_ASSESSMENT_DONE=true` only after that is done.

## Migration
`0050_identity_verification` (and `0049_myedu_portal_url`) must be applied by you; I did not touch production.

## Lifecycle and signals (Trust overview)
- Profile > Verification lists three separate claims, built only on the server from the provider-backed attempt AND a current `identity_checks` row: Legal name matched, Date of birth matched, 18+ confirmed. They never carry the name, date of birth or number, are `never_public`, and are not counted in the "verified" total twice.
- Every read (`/v1/idv/me`, `/v1/trust`) first runs `sync`: if the evidence expired (2 years), was revoked or withdrawn (also by moderation), the attempt becomes `re_verification_required` or `revoked`, the stored legal name is erased, and the signals disappear. Nothing is shown from a cached "verified".
- Provider unavailable, failed, mismatch and age results show no signals. Pending attempts show none.
- Identity verification and university affiliation share no table, status or claim.

## Keys and production configuration
- `EVIDENCE_ENCRYPTION_KEY` / `EVIDENCE_ENCRYPTION_KEYS` seal the entered details only while a check is pending (the key version is stored per attempt, so rotation works). If a provider is configured without one, the API now refuses to start with a clear message.
- `IDV_FINGERPRINT_KEY` is a keyed HMAC for duplicate detection. It is NOT rotatable without losing duplicate detection for existing verified credentials: keep it stable and backed up, and never reuse another key. Without it passports cannot be compared, and no provider can be enabled.
- Retention job (every 6 hours from the API): attempts that are not currently verified are deleted 90 days after their last change; used-result nonces after 2 days. Audit events (`verification_events`) stay and hold no personal data.
- Not in `render.yaml` on purpose: add `IDV_FINGERPRINT_KEY` (openssl rand -hex 32) and provider variables by hand, only when a provider is authorised.

## Didit (native provider)
`IDV_PASSPORT_PROVIDER=didit` enables the built-in Didit integration (see `docs/DIDIT_SETUP.md`). It needs migration 0051. With it, the passport number is not typed into OLOra at all.
