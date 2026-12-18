-- 0053: connection-request notifications, and one relationship-level introduction permission.
--
-- 1. notification_outbox may hold request-less connection events: connection_requested (to the person asked) and connection_declined (to the person who asked).
--    payload.ref is the relationship id. One row per recipient, event and relationship.
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined'));
CREATE UNIQUE INDEX IF NOT EXISTS outbox_connection_event_once ON notification_outbox (recipient_user_id, event_type, (payload->>'ref')) WHERE request_id IS NULL AND event_type IN ('connection_requested','connection_declined');

-- 2. Introductions. users.accepts_introductions defaulted to OFF and sign-up never set it, so a new member could not carry anyone's introduction until they found a switch.
--    It now means "I have paused introductions through me": ON for everybody who never said no. Per-connection consent (relationship_confirmations.allows_traversal) is unchanged.
--    A person who EXPLICITLY refused (consent row introduction_requests, granted = false) stays off; nobody's choice is overridden. No one's profile or contact details change.
UPDATE users u SET accepts_introductions = true
 WHERE NOT u.accepts_introductions AND NOT EXISTS (SELECT 1 FROM consents c WHERE c.user_id = u.id AND c.consent_type = 'introduction_requests' AND NOT c.granted);
ALTER TABLE users ALTER COLUMN accepts_introductions SET DEFAULT true;
