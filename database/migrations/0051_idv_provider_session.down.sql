DROP INDEX IF EXISTS idv_provider_session_once;
ALTER TABLE IF EXISTS idv_attempts DROP COLUMN IF EXISTS provider_session_id;
