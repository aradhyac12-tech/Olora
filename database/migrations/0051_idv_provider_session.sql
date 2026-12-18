-- Didit session id for an identity attempt: lets the provider's webhook find the attempt. Not personal data.
ALTER TABLE idv_attempts ADD COLUMN IF NOT EXISTS provider_session_id text;
CREATE UNIQUE INDEX IF NOT EXISTS idv_provider_session_once ON idv_attempts (provider_session_id) WHERE provider_session_id IS NOT NULL;
