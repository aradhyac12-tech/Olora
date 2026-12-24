-- Rollback of 0058. Results of photo and age checks are lost; identities reviewed from a document photo are ended, because the old rules cannot describe them.
CREATE OR REPLACE FUNCTION wcim_has_restriction(u uuid, kinds text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM account_restrictions a WHERE a.user_id = u AND a.kind = ANY(kinds) AND a.lifted_at IS NULL AND (a.ends_at IS NULL OR a.ends_at > now()))
$$;
DROP FUNCTION wcim_age_held(uuid);
DELETE FROM notification_outbox WHERE event_type IN ('check_decided','check_waiting');
ALTER TABLE notification_outbox DROP CONSTRAINT outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined'));
DROP TRIGGER user_avatars_photo_changed ON user_avatars; DROP TRIGGER user_avatars_photo_removed ON user_avatars; DROP FUNCTION wcim_photo_changed();
ALTER TABLE identity_checks DROP CONSTRAINT identity_verified_has_evidence;
UPDATE identity_checks SET status = 'revoked', method = NULL, reason_code = 'issued_in_error' WHERE method = 'document_photo_review';
ALTER TABLE identity_checks ADD CONSTRAINT identity_verified_has_evidence CHECK (status <> 'verified' OR (method IS NOT NULL AND verified_at IS NOT NULL AND expires_at IS NOT NULL AND verified_name IS NOT NULL
  AND checks @> ARRAY['document_viewed_live','person_matches_document','name_matches_profile']::text[]));
ALTER TABLE identity_checks DROP CONSTRAINT identity_checks_method_check;
ALTER TABLE identity_checks ADD CONSTRAINT identity_checks_method_check CHECK (method IN ('live_video_document_check','in_person_document_check','external_provider'));
DELETE FROM verification_events WHERE dimension IN ('photo','age');
ALTER TABLE verification_events DROP CONSTRAINT verification_events_dimension_check;
ALTER TABLE verification_events ADD CONSTRAINT verification_events_dimension_check CHECK (dimension IN ('contact','identity','affiliation'));
DROP TABLE profile_gender, integrity_signals, photo_prints, document_prints, case_files, live_sessions, review_cases, trust_checks;
DROP FUNCTION wcim_case_closed(); DROP FUNCTION wcim_trust_check_guard();
