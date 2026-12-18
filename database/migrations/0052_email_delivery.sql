-- Email delivery on the existing notification outbox (no second outbox).
-- Existing rows are marked "skipped" so switching email on never mails old history.
ALTER TABLE notification_outbox
  ADD COLUMN emailed_at timestamptz,
  ADD COLUMN email_outcome text CHECK (email_outcome IN ('sent','skipped','failed')),
  ADD COLUMN email_attempts integer NOT NULL DEFAULT 0 CHECK (email_attempts >= 0),
  ADD COLUMN email_available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN email_message_id text,
  ADD COLUMN email_error text;
UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'skipped';
CREATE INDEX outbox_email_idx ON notification_outbox (email_available_at, id) WHERE emailed_at IS NULL;

-- Events that belong to no introduction (welcome, a confirmed connection) have no request.
ALTER TABLE notification_outbox ALTER COLUMN request_id DROP NOT NULL;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed'));
-- One welcome per person; one confirmation per person and connection (payload.ref = the connection id).
CREATE UNIQUE INDEX outbox_welcome_once ON notification_outbox (recipient_user_id) WHERE request_id IS NULL AND event_type = 'welcome';
CREATE UNIQUE INDEX outbox_connection_once ON notification_outbox (recipient_user_id, (payload->>'ref')) WHERE request_id IS NULL AND event_type = 'connection_confirmed';
