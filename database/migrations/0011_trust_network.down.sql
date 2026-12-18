-- Rollback of 0011 for local/test use. DESTROYS verification, community, moderation, invitation and metric data.
BEGIN;
DROP TRIGGER users_refuse_banned ON users;
DROP TRIGGER users_keep_ban ON users;
DROP TRIGGER users_name_change_revokes ON users;
DROP TRIGGER introduction_restriction_guard ON introduction_requests;
-- the view must be rebuilt without wcim_suspended before that function can go (definition identical to 0008)
CREATE OR REPLACE VIEW wcim_trusted_relationships AS
SELECT r.*
FROM relationships r
WHERE r.source_user_id <> r.target_user_id
  AND r.relationship_type IN ('acquaintance','colleague','classmate','family','community_member')
  AND r.verification_status = 'confirmed' AND r.confirmed_at IS NOT NULL
  AND (SELECT count(DISTINCT c.confirming_user_id) FROM relationship_confirmations c
        WHERE c.relationship_id = r.id AND c.confirmation_status = 'confirmed' AND c.revoked_at IS NULL
          AND c.confirmed_at IS NOT NULL AND c.confirming_user_id IN (r.source_user_id, r.target_user_id)) = 2
  AND r.permission_status = 'granted'
  AND (r.expires_at IS NULL OR r.expires_at > now())
  AND r.revoked_at IS NULL
  AND NOT wcim_users_blocked(r.source_user_id, r.target_user_id);
DROP TABLE rate_limit_buckets, metric_daily, introduction_outcomes, invite_redemptions, invite_links, offnet_requests, banned_identifiers,
  appeals, account_restrictions, moderation_actions, report_notes, community_members, communities, affiliations, institution_invite_codes,
  institution_admins, institution_domains, verification_codes, institutions, verification_events, verification_evidence_refs, identity_checks,
  contact_verifications, trust_audit_events, staff_roles;
DROP FUNCTION wcim_invite_link_guard(), wcim_offnet_guard(), wcim_refuse_banned(), wcim_keep_ban_on_delete(), wcim_intro_restriction_guard(),
  wcim_suspended(uuid), wcim_has_restriction(uuid, text[]), wcim_name_change_revokes(), wcim_append_only_nullable_refs();
-- reports back to the 0006 shape; rows using new values are removed or folded into the old vocabulary
DELETE FROM reports WHERE kind = 'impersonation';
UPDATE reports SET status = 'reviewed' WHERE status IN ('needs_info','actioned');
UPDATE reports SET reason = 'other' WHERE reason NOT IN ('spam','harassment','impersonation','unsafe','other');
DROP INDEX reports_open_once_uq, reports_queue_idx;
ALTER TABLE reports DROP COLUMN evidence_url, DROP COLUMN info_request, DROP COLUMN reporter_reply, DROP COLUMN resolved_at;
ALTER TABLE reports DROP CONSTRAINT reports_kind_check;
ALTER TABLE reports ADD CONSTRAINT reports_kind_check CHECK (kind IN ('user','invitation_abuse'));
ALTER TABLE reports DROP CONSTRAINT reports_reason_check;
ALTER TABLE reports ADD CONSTRAINT reports_reason_check CHECK (reason IN ('spam','harassment','impersonation','unsafe','other'));
ALTER TABLE reports DROP CONSTRAINT reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check CHECK (status IN ('open','reviewed','dismissed'));
CREATE UNIQUE INDEX reports_open_once_uq ON reports (reporter_id, reported_user_id, kind) WHERE status = 'open';
DROP INDEX users_name_search_idx;
ALTER TABLE users DROP COLUMN headline, DROP COLUMN location_text, DROP COLUMN distinguishing_note, DROP COLUMN findable_by_name,
  DROP COLUMN show_contact_verified, DROP COLUMN show_identity_check, DROP COLUMN show_mutual_connections, DROP COLUMN show_account_age,
  DROP COLUMN allow_offnet_requests, DROP COLUMN onboarding_dismissed_at, DROP COLUMN last_active_on;
COMMIT;
