DELETE FROM notification_outbox WHERE event_type IN ('community_request','community_approved','community_declined');
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined'));
DROP TABLE IF EXISTS email_suppressions;
DROP INDEX IF EXISTS outbox_email_message_idx;
ALTER TABLE notification_outbox DROP COLUMN IF EXISTS email_delivery;
DROP INDEX IF EXISTS notification_prefs_email_key;
ALTER TABLE notification_prefs DROP COLUMN IF EXISTS email_key, DROP COLUMN IF EXISTS email_updates;
