-- 0024_phone_verification.sql — a one-time code can prove a member controls the contact number they gave. Depends on 0011, 0017.
BEGIN;
ALTER TABLE user_contacts ADD COLUMN verified_at timestamptz;
ALTER TABLE verification_codes DROP CONSTRAINT verification_codes_purpose_check;
ALTER TABLE verification_codes ADD CONSTRAINT verification_codes_purpose_check CHECK (purpose IN ('contact_email','institution_email','contact_phone'));
COMMIT;
