-- Rollback restores the old UNIQUE lookup index. If two members already share a token, the later member's token row is deleted first (rebuildable derived data, but that
-- member stops matching by that value until 0034 is applied again). Review before running in production.
BEGIN;
DELETE FROM contact_match_tokens a USING contact_match_tokens b
 WHERE a.channel = b.channel AND a.key_version = b.key_version AND a.token = b.token AND a.user_id > b.user_id;
DROP INDEX IF EXISTS contact_match_tokens_lookup;
CREATE UNIQUE INDEX contact_match_tokens_lookup ON contact_match_tokens (channel, key_version, token);
COMMIT;
