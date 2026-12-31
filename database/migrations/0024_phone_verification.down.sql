BEGIN;
DELETE FROM verification_codes WHERE purpose = 'contact_phone';
ALTER TABLE verification_codes DROP CONSTRAINT IF EXISTS verification_codes_purpose_check;
ALTER TABLE verification_codes ADD CONSTRAINT verification_codes_purpose_check CHECK (purpose IN ('contact_email','institution_email'));
ALTER TABLE IF EXISTS user_contacts DROP COLUMN IF EXISTS verified_at;
COMMIT;
