-- Rollback removes the trust-count preference and restores the original consent type set.
BEGIN;
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_consent_type_check;
ALTER TABLE consents ADD CONSTRAINT consents_consent_type_check CHECK (consent_type IN ('discoverability','introduction_requests','data_import','profile_visibility'));
ALTER TABLE users DROP COLUMN IF EXISTS show_trust_count;
COMMIT;
