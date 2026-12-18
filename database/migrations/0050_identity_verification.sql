-- 0050: document-free identity verification (legal name, date of birth, 18+). OLOra never stores a credential number or a document:
-- only a masked tail, a keyed HMAC fingerprint (duplicate detection), the provider's verdict and, while an attempt is open, the entered
-- details sealed with the evidence key. Sealed details are wiped when the attempt ends.
CREATE TABLE idv_attempts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method          text NOT NULL CHECK (method IN ('passport','aadhaar','pan')),
  status          text NOT NULL CHECK (status IN ('details_submitted','provider_pending','provider_unavailable','format_validated_identity_unverified','identity_verified',
                    'identity_mismatch','age_ineligible','needs_review','verification_failed','re_verification_required','revoked','cancelled')),
  reason_code     text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z0-9_]{3,40}$'),
  issuing_country text CHECK (issuing_country IS NULL OR issuing_country ~ '^[A-Z]{2}$'),
  credential_mask text,
  credential_fp   text CHECK (credential_fp IS NULL OR credential_fp ~ '^[0-9a-f]{64}$'),
  credential_expiry date,
  provider_id     text CHECK (provider_id IS NULL OR provider_id ~ '^[a-z0-9_-]{1,32}$'),
  state_hash      text CHECK (state_hash IS NULL OR state_hash ~ '^[0-9a-f]{64}$'),
  sealed_details  bytea, sealed_iv bytea, sealed_tag bytea, key_version int,
  input_validated boolean NOT NULL DEFAULT false,
  name_result     text CHECK (name_result IS NULL OR name_result IN ('exact','potential','mismatch')),
  dob_matched     boolean,
  age_confirmed   boolean NOT NULL DEFAULT false,
  consent_at      timestamptz NOT NULL,
  consent_version text NOT NULL CHECK (consent_version ~ '^[a-z0-9._-]{1,24}$'),
  consent_provider text NOT NULL CHECK (consent_provider ~ '^[a-z0-9_-]{1,32}$'),
  expires_at      timestamptz NOT NULL,
  verified_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- "verified" is impossible without a provider, an exact name match, a matched date of birth, confirmed age and an input check.
  CONSTRAINT idv_verified_needs_everything CHECK (status <> 'identity_verified' OR (provider_id IS NOT NULL AND name_result = 'exact' AND dob_matched IS TRUE AND age_confirmed AND input_validated AND verified_at IS NOT NULL)),
  CONSTRAINT idv_age_needs_provider_or_input CHECK (NOT age_confirmed OR input_validated)
);
-- One open attempt per person; one active verified identity per credential (across people).
CREATE UNIQUE INDEX idv_one_open ON idv_attempts (user_id) WHERE status IN ('details_submitted','provider_pending');
CREATE UNIQUE INDEX idv_credential_once ON idv_attempts (method, credential_fp) WHERE status = 'identity_verified' AND credential_fp IS NOT NULL;
CREATE INDEX idv_user ON idv_attempts (user_id, created_at DESC);
-- Replay protection: a provider result (its nonce) is accepted once.
CREATE TABLE idv_result_nonces (
  provider   text NOT NULL, nonce text NOT NULL, attempt_id uuid NOT NULL REFERENCES idv_attempts(id) ON DELETE CASCADE,
  seen_at    timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (provider, nonce)
);
