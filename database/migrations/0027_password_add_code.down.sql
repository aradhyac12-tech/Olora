BEGIN;
DELETE FROM verification_codes WHERE purpose = 'password_add';
ALTER TABLE verification_codes DROP CONSTRAINT verification_codes_purpose_check;
ALTER TABLE verification_codes ADD CONSTRAINT verification_codes_purpose_check CHECK (purpose IN ('contact_email','institution_email','contact_phone'));
COMMIT;
