-- Rollback of 0008. DATA LOSS: usernames, Instagram proofs, OAuth states and request notes are dropped.
-- The invitation tables are re-created EMPTY (the link system's data was destroyed by 0008 and cannot come back).
BEGIN;
DROP VIEW wcim_trusted_relationships;
ALTER TABLE relationship_audit_events DROP CONSTRAINT relationship_audit_events_event_type_check;
DELETE FROM relationship_audit_events WHERE event_type IN ('connection_requested','identity_visibility_changed','username_set','username_changed','instagram_verified');
ALTER TABLE relationship_audit_events ADD CONSTRAINT relationship_audit_events_event_type_check CHECK (event_type IN ('invitation_created','invitation_revoked','invitation_accepted','invitation_declined',
  'connection_confirmed','connection_declined','connection_revoked','connection_withdrawn','connection_expired',
  'connection_permission_changed','user_blocked','user_unblocked','report_filed','privacy_changed','profile_changed',
  'identity_added','identity_removed'));
DROP INDEX relationships_live_pair_uq;

CREATE TABLE invitations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose           text NOT NULL CHECK (purpose IN ('connect','introduce')),
  token_hash        text NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  relationship_type text,
  note              text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 200),
  max_uses          integer,
  use_count         integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  revoked_at        timestamptz,
  CONSTRAINT inv_expiry_after_creation CHECK (expires_at > created_at),
  CONSTRAINT inv_expiry_bounded CHECK (expires_at <= created_at + interval '90 days'),
  CONSTRAINT inv_revoked_after_creation CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  CONSTRAINT inv_purpose_shape CHECK (
    (purpose = 'connect' AND relationship_type IS NOT NULL AND relationship_type IN ('acquaintance','colleague','classmate','family','community_member') AND max_uses IS NOT NULL AND max_uses BETWEEN 1 AND 25)
    OR (purpose = 'introduce' AND relationship_type IS NULL AND max_uses IS NULL AND note IS NULL)),
  CONSTRAINT inv_use_bounds CHECK (use_count >= 0 AND (max_uses IS NULL OR use_count <= max_uses))
);
CREATE UNIQUE INDEX invitations_token_hash_uq ON invitations (token_hash);
CREATE INDEX invitations_owner_idx ON invitations (owner_id, created_at DESC);
CREATE FUNCTION wcim_invitation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_id <> OLD.owner_id OR NEW.purpose <> OLD.purpose OR NEW.token_hash <> OLD.token_hash
     OR NEW.created_at <> OLD.created_at OR NEW.expires_at <> OLD.expires_at
     OR NEW.relationship_type IS DISTINCT FROM OLD.relationship_type OR NEW.max_uses IS DISTINCT FROM OLD.max_uses
     OR NEW.note IS DISTINCT FROM OLD.note THEN
    RAISE EXCEPTION 'invitation owner, token, purpose, type, expiry and limits are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'a revoked invitation cannot be revived' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.use_count < OLD.use_count THEN RAISE EXCEPTION 'invitation use_count cannot decrease' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invitations_guard BEFORE UPDATE ON invitations FOR EACH ROW EXECUTE FUNCTION wcim_invitation_guard();
CREATE TABLE invitation_redemptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id   uuid NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outcome         text NOT NULL CHECK (outcome IN ('accepted','declined')),
  relationship_id uuid REFERENCES relationships(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT redemption_once UNIQUE (invitation_id, user_id)
);
CREATE INDEX invitation_redemptions_user_idx ON invitation_redemptions (user_id);
ALTER TABLE relationships ADD COLUMN invitation_id uuid REFERENCES invitations(id) ON DELETE SET NULL;
ALTER TABLE reports ADD COLUMN invitation_id uuid REFERENCES invitations(id) ON DELETE SET NULL;
ALTER TABLE relationship_audit_events ADD COLUMN invitation_id uuid REFERENCES invitations(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX relationships_live_pair_uq ON relationships (LEAST(source_user_id, target_user_id), GREATEST(source_user_id, target_user_id))
  WHERE revoked_at IS NULL AND direction = 'mutual' AND invitation_id IS NOT NULL;

ALTER TABLE relationships DROP COLUMN request_note;
DROP TABLE instagram_oauth_states;
DROP INDEX external_profiles_verified_account_uq;
ALTER TABLE external_profiles DROP CONSTRAINT ext_public_needs_verified, DROP CONSTRAINT ext_verified_has_proof,
  DROP COLUMN is_public, DROP COLUMN verified_at, DROP COLUMN provider_user_id;
DROP INDEX users_username_uq;
ALTER TABLE users DROP CONSTRAINT users_username_format, DROP COLUMN username_changed_at, DROP COLUMN username;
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
