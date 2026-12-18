-- Live apply for 0036 (browser push + quiet hours). Safe to run twice. Run 0031-0035 first (apply-0031-0035.sql).
CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL CHECK (length(endpoint) BETWEEN 20 AND 1024 AND endpoint LIKE 'https://%'),
  p256dh text NOT NULL CHECK (length(p256dh) BETWEEN 80 AND 100),
  auth text NOT NULL CHECK (length(auth) BETWEEN 20 AND 30),
  created_at timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_endpoint_unique UNIQUE (endpoint));
CREATE INDEX IF NOT EXISTS web_push_user_idx ON web_push_subscriptions (user_id);
ALTER TABLE web_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_prefs ADD COLUMN IF NOT EXISTS quiet_start smallint CHECK (quiet_start BETWEEN 0 AND 1439), ADD COLUMN IF NOT EXISTS quiet_end smallint CHECK (quiet_end BETWEEN 0 AND 1439), ADD COLUMN IF NOT EXISTS tz_offset smallint CHECK (tz_offset BETWEEN -840 AND 840);
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiet_all_or_none') THEN
  ALTER TABLE notification_prefs ADD CONSTRAINT quiet_all_or_none CHECK ((quiet_start IS NULL) = (quiet_end IS NULL) AND (quiet_start IS NULL) = (tz_offset IS NULL)); END IF; END $$;
