-- Browser push: one row per subscribed browser. The endpoint is only a delivery address; keys let the server encrypt for that browser alone.
CREATE TABLE web_push_subscriptions (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   text NOT NULL CHECK (length(endpoint) BETWEEN 20 AND 1024 AND endpoint LIKE 'https://%'),
  p256dh     text NOT NULL CHECK (length(p256dh) BETWEEN 80 AND 100),
  auth       text NOT NULL CHECK (length(auth) BETWEEN 20 AND 30),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT web_push_endpoint_unique UNIQUE (endpoint)
);
CREATE INDEX web_push_user_idx ON web_push_subscriptions (user_id);
ALTER TABLE web_push_subscriptions ENABLE ROW LEVEL SECURITY;
-- Quiet hours: minutes after local midnight (0-1439) and the person's UTC offset in minutes. Both null = no quiet hours. Updates that need an answer wait; they are not dropped.
ALTER TABLE notification_prefs ADD COLUMN quiet_start smallint CHECK (quiet_start BETWEEN 0 AND 1439), ADD COLUMN quiet_end smallint CHECK (quiet_end BETWEEN 0 AND 1439), ADD COLUMN tz_offset smallint CHECK (tz_offset BETWEEN -840 AND 840),
  ADD CONSTRAINT quiet_all_or_none CHECK ((quiet_start IS NULL) = (quiet_end IS NULL) AND (quiet_start IS NULL) = (tz_offset IS NULL));
