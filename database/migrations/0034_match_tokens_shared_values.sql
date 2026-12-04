-- 0034_match_tokens_shared_values.sql — several members may hold the same verified phone number, so a token is no longer unique across members.
-- Forward-only fix for 0031: the lookup index was UNIQUE (channel, key_version, token), which made the second member's token vanish (ON CONFLICT DO NOTHING).
-- The per-member row is still unique (PRIMARY KEY user_id, channel, key_version). Tokens are derived data: the API rebuilds any missing one within minutes.
BEGIN;
DROP INDEX IF EXISTS contact_match_tokens_lookup;
CREATE INDEX contact_match_tokens_lookup ON contact_match_tokens (channel, key_version, token, user_id);
COMMIT;
