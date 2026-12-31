ALTER TABLE users ALTER COLUMN accepts_introductions SET DEFAULT false;
DROP INDEX IF EXISTS outbox_connection_event_once;
DELETE FROM notification_outbox WHERE event_type IN ('connection_requested','connection_declined');
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed'));
