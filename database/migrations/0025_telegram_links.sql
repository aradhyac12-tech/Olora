-- 0025_telegram_links.sql — a one-time link that lets a member confirm their number by sharing their Telegram contact with Olora's bot. Depends on 0024.
BEGIN;
CREATE TABLE telegram_links (
  token_hash       text PRIMARY KEY,                                   -- sha256 of the link token; the token itself is never stored
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  telegram_user_id bigint,                                             -- set when the member opens the link in Telegram
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX telegram_links_user ON telegram_links (user_id);
CREATE INDEX telegram_links_tg ON telegram_links (telegram_user_id) WHERE telegram_user_id IS NOT NULL;
COMMIT;
