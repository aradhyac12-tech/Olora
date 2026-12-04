-- 0010_trust_visibility.sql
-- Retire existing Instagram profile proofs from product use and add explicit consent for public trust counts.
-- Legacy OAuth schema is retained for rollback/upgrade compatibility; the application no longer configures or exposes this flow.
BEGIN;
ALTER TABLE users ADD COLUMN show_trust_count boolean NOT NULL DEFAULT false;
ALTER TABLE consents DROP CONSTRAINT IF EXISTS consents_consent_type_check;
ALTER TABLE consents ADD CONSTRAINT consents_consent_type_check CHECK (consent_type IN ('discoverability','introduction_requests','data_import','profile_visibility','public_trust_count'));
DELETE FROM external_profiles WHERE platform='instagram';
COMMIT;
