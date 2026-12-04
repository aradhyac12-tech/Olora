-- Records what actually happened to a notification's phone push, so "pushed_at" is never read as "delivered".
-- NULL = not attempted yet; sent = at least one device accepted it; no_device = the person has no registered phone; failed = every attempt failed.
ALTER TABLE notification_outbox ADD COLUMN push_outcome text CHECK (push_outcome IN ('sent','no_device','failed'));
