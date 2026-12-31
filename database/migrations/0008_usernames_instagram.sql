-- 0008_usernames_instagram.sql — usernames, verified Instagram identities, and REMOVAL of the invitation-link system.
-- Depends on 0001-0006. Rollback: 0008_usernames_instagram.down.sql (the dropped invitation data is NOT restored).
BEGIN;

-- ---------------------------------------------------------------------------------------------------------------------
-- Usernames: lowercase handle, 3-30 chars of a-z 0-9 . _ ; starts/ends alphanumeric; no two separators in a row.
-- Nullable so existing accounts keep working; the app makes them pick one before use.
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE users
  ADD COLUMN username            text,
  ADD COLUMN username_changed_at timestamptz,
  ADD CONSTRAINT users_username_format CHECK (username IS NULL OR (username ~ '^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$' AND username !~ '[._]{2}'));
CREATE UNIQUE INDEX users_username_uq ON users (username) WHERE username IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------------
-- External identities: VERIFIED means the identity provider itself proved control (OAuth), recorded with the provider's
-- immutable account id. One provider account can be verified by ONE Olora user.
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE external_profiles
  ADD COLUMN provider_user_id text CHECK (provider_user_id IS NULL OR length(provider_user_id) BETWEEN 1 AND 64),
  ADD COLUMN verified_at      timestamptz,
  ADD COLUMN is_public        boolean NOT NULL DEFAULT false,   -- owner chose to show this (verified) handle on their profile card
  ADD CONSTRAINT ext_verified_has_proof CHECK (verification_status <> 'verified' OR (platform = 'instagram' AND provider_user_id IS NOT NULL AND verified_at IS NOT NULL)) NOT VALID,
  ADD CONSTRAINT ext_public_needs_verified CHECK (NOT is_public OR verification_status = 'verified') NOT VALID;
CREATE UNIQUE INDEX external_profiles_verified_account_uq ON external_profiles (platform, provider_user_id) WHERE verification_status = 'verified';

-- Single-use, short-lived OAuth state. Only SHA-256(state) is stored.
CREATE TABLE instagram_oauth_states (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state_hash  text NOT NULL CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  client      text NOT NULL CHECK (client IN ('web','app')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz,
  CONSTRAINT igstate_expiry CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 minutes')
);
CREATE UNIQUE INDEX instagram_oauth_states_hash_uq ON instagram_oauth_states (state_hash);
CREATE INDEX instagram_oauth_states_user_idx ON instagram_oauth_states (user_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- Remove the link system. Connection requests now go by username and carry their note on the relationship itself.
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE relationships ADD COLUMN request_note text CHECK (request_note IS NULL OR length(btrim(request_note)) BETWEEN 1 AND 200);

-- The trusted-graph view selects r.*, so it must be dropped and re-created around column changes (definition unchanged).
DROP VIEW wcim_trusted_relationships;
DROP TABLE invitation_redemptions;
ALTER TABLE relationships DROP COLUMN invitation_id;            -- also drops relationships_live_pair_uq
ALTER TABLE reports DROP COLUMN invitation_id;
ALTER TABLE relationship_audit_events DROP COLUMN invitation_id;
DROP TRIGGER invitations_guard ON invitations;
DROP FUNCTION wcim_invitation_guard();
DROP TABLE invitations;

-- No duplicate LIVE relationship per pair for relationships created through the request lifecycle (initiated_by IS NOT NULL).
CREATE UNIQUE INDEX relationships_live_pair_uq ON relationships (LEAST(source_user_id, target_user_id), GREATEST(source_user_id, target_user_id))
  WHERE revoked_at IS NULL AND direction = 'mutual' AND initiated_by IS NOT NULL;

ALTER TABLE relationship_audit_events DROP CONSTRAINT relationship_audit_events_event_type_check;
ALTER TABLE relationship_audit_events ADD CONSTRAINT relationship_audit_events_event_type_check CHECK (event_type IN (
  'invitation_created','invitation_revoked','invitation_accepted','invitation_declined',   -- legacy rows only
  'connection_requested','connection_confirmed','connection_declined','connection_revoked','connection_withdrawn','connection_expired',
  'connection_permission_changed','user_blocked','user_unblocked','report_filed','privacy_changed','profile_changed',
  'identity_added','identity_removed','identity_visibility_changed','username_set','username_changed','instagram_verified'));

CREATE VIEW wcim_trusted_relationships AS
SELECT r.*
FROM relationships r
WHERE r.source_user_id <> r.target_user_id                                                            -- 1 distinct participants
  AND r.relationship_type IN ('acquaintance','colleague','classmate','family','community_member')      -- 2 eligible type
  AND r.verification_status = 'confirmed' AND r.confirmed_at IS NOT NULL
  AND (SELECT count(DISTINCT c.confirming_user_id) FROM relationship_confirmations c                  -- 3+4 both confirmations, both active
        WHERE c.relationship_id = r.id AND c.confirmation_status = 'confirmed' AND c.revoked_at IS NULL
          AND c.confirmed_at IS NOT NULL AND c.confirming_user_id IN (r.source_user_id, r.target_user_id)) = 2
  AND r.permission_status = 'granted'                                                                  -- 5 permission
  AND (r.expires_at IS NULL OR r.expires_at > now())                                                   -- 6 not expired
  AND r.revoked_at IS NULL                                                                             -- 7 not revoked
  AND NOT wcim_users_blocked(r.source_user_id, r.target_user_id);                                      -- 8 no block, either direction

COMMIT;
