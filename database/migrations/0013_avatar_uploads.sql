-- 0013_avatar_uploads.sql — profile photos uploaded from the device, replacing user-typed picture links. Depends on 0011.
-- users.avatar_url now holds either NULL, a legacy https link (kept until its owner replaces or removes it) or the API path of an uploaded photo.
BEGIN;

CREATE TABLE user_avatars (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  public_key text NOT NULL UNIQUE CHECK (public_key ~ '^[A-Za-z0-9_-]{43}$'),
  image      bytea NOT NULL CHECK (octet_length(image) BETWEEN 100 AND 102400), -- a small re-encoded JPEG, metadata stripped by the API
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users DROP CONSTRAINT users_avatar_https;
ALTER TABLE users ADD CONSTRAINT users_avatar_https
  CHECK (avatar_url IS NULL OR ((avatar_url ~ '^https://[^[:space:]]+$' OR avatar_url ~ '^/v1/avatars/[A-Za-z0-9_-]{43}$') AND length(avatar_url) <= 500)) NOT VALID;

COMMIT;
