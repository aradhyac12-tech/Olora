DROP INDEX IF EXISTS outbox_push_idx;
ALTER TABLE notification_outbox DROP COLUMN IF EXISTS pushed_at;
DROP TABLE IF EXISTS device_tokens;
