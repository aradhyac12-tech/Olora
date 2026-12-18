DROP INDEX IF EXISTS outbox_connection_once;
DROP INDEX IF EXISTS outbox_welcome_once;
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
DELETE FROM notification_outbox WHERE request_id IS NULL;
ALTER TABLE notification_outbox ALTER COLUMN request_id SET NOT NULL;
DROP INDEX IF EXISTS outbox_email_idx;
ALTER TABLE notification_outbox DROP COLUMN IF EXISTS email_error, DROP COLUMN IF EXISTS email_message_id, DROP COLUMN IF EXISTS email_available_at, DROP COLUMN IF EXISTS email_attempts, DROP COLUMN IF EXISTS email_outcome, DROP COLUMN IF EXISTS emailed_at;
