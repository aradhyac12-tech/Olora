-- Rollback of 0031. Matching falls back to nothing: the previous code path is not restored by the schema alone (deploy the previous API with it).
BEGIN;
DROP TRIGGER IF EXISTS users_email_drop_tokens ON users;
DROP TRIGGER IF EXISTS user_contacts_drop_tokens ON user_contacts;
DROP TRIGGER IF EXISTS contact_verifications_drop_tokens ON contact_verifications;
DROP FUNCTION IF EXISTS contact_drop_match_tokens();
ALTER TABLE IF EXISTS people_finding DROP COLUMN IF EXISTS by_phone;
DROP TABLE IF EXISTS contact_match_usage;
DROP TABLE IF EXISTS contact_match_tokens;
COMMIT;
