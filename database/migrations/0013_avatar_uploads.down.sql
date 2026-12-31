-- Rollback of 0013. DESTROYS uploaded photos.
BEGIN;
UPDATE users SET avatar_url = NULL WHERE avatar_url LIKE '/v1/avatars/%';
ALTER TABLE users DROP CONSTRAINT users_avatar_https;
ALTER TABLE users ADD CONSTRAINT users_avatar_https
  CHECK (avatar_url IS NULL OR (avatar_url ~ '^https://[^[:space:]]+$' AND length(avatar_url) <= 500)) NOT VALID;
DROP TABLE user_avatars;
COMMIT;
