-- 0027_password_add_code.sql — a member who signed in without a password (for example with Google) can add one after proving control of their email with a one-time code. Depends on 0024.
BEGIN;
ALTER TABLE verification_codes DROP CONSTRAINT verification_codes_purpose_check;
ALTER TABLE verification_codes ADD CONSTRAINT verification_codes_purpose_check CHECK (purpose IN ('contact_email','institution_email','contact_phone','password_add'));
COMMIT;
