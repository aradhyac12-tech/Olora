ALTER TABLE IF EXISTS notification_prefs DROP CONSTRAINT IF EXISTS quiet_all_or_none, DROP COLUMN IF EXISTS quiet_start, DROP COLUMN IF EXISTS quiet_end, DROP COLUMN IF EXISTS tz_offset;
DROP TABLE IF EXISTS web_push_subscriptions;
