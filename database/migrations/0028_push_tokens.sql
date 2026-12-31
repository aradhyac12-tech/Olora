-- Phone push (FCM): one row per installed app. A token is only a delivery address; it carries no content and is removed on sign-out or when FCM says it is dead.
CREATE TABLE device_tokens (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token      text NOT NULL CHECK (length(token) BETWEEN 20 AND 4096),
  platform   text NOT NULL DEFAULT 'android' CHECK (platform = 'android'),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT device_tokens_token_unique UNIQUE (token)
);
CREATE INDEX device_tokens_user_idx ON device_tokens (user_id);
-- When the push for an outbox row was handled (sent, or given up). Existing rows count as handled so nobody is sent old news.
ALTER TABLE notification_outbox ADD COLUMN pushed_at timestamptz;
UPDATE notification_outbox SET pushed_at = now();
CREATE INDEX outbox_push_idx ON notification_outbox (id) WHERE pushed_at IS NULL;
