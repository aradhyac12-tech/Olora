BEGIN;
DROP INDEX IF EXISTS outbox_recipient_idx;
ALTER TABLE IF EXISTS notification_outbox DROP COLUMN IF EXISTS read_at;
DROP TABLE IF EXISTS policy_acceptances;
COMMIT;
