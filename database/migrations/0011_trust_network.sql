-- 0011_trust_network.sql — Slice 5.3: verification dimensions, institutions & affiliations, communities, impersonation moderation,
-- invitation links, off-network introduction requests, introduction outcomes, privacy-safe metrics, shared rate limits.
-- Depends on 0001-0010. Forward-only in production; 0011_trust_network.down.sql exists for local/test rollback and DESTROYS the new data.
-- Only hashes of invitation tokens, verification codes and institutional email addresses are stored. No identity documents, selfies or biometrics.
BEGIN;

-- ---------------------------------------------------------------------------------------------------------------------
-- users: distinguishing information (self-declared) and per-indicator display consent. Every new display flag defaults to OFF.
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE users
  ADD COLUMN headline               text CHECK (headline IS NULL OR length(btrim(headline)) BETWEEN 1 AND 120),
  ADD COLUMN location_text          text CHECK (location_text IS NULL OR length(btrim(location_text)) BETWEEN 1 AND 80),
  ADD COLUMN distinguishing_note    text CHECK (distinguishing_note IS NULL OR length(btrim(distinguishing_note)) BETWEEN 1 AND 200),
  ADD COLUMN findable_by_name       boolean NOT NULL DEFAULT false,
  ADD COLUMN show_contact_verified  boolean NOT NULL DEFAULT false,
  ADD COLUMN show_identity_check    boolean NOT NULL DEFAULT false,
  ADD COLUMN show_mutual_connections boolean NOT NULL DEFAULT false,
  ADD COLUMN show_account_age       boolean NOT NULL DEFAULT false,
  ADD COLUMN allow_offnet_requests  boolean NOT NULL DEFAULT true,   -- only matters while accepts_introductions is also on
  ADD COLUMN onboarding_dismissed_at timestamptz,
  ADD COLUMN last_active_on         date;
CREATE INDEX users_name_search_idx ON users (lower(display_name) text_pattern_ops) WHERE findable_by_name AND discoverable AND account_status = 'active';

-- ---------------------------------------------------------------------------------------------------------------------
-- Staff roles. Granted out-of-band (scripts/grant-role.mjs); there is deliberately NO HTTP route that grants them.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE staff_roles (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('admin','moderator','identity_reviewer','analyst')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE trust_audit_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_type   text NOT NULL CHECK (event_type ~ '^[a-z_]{3,60}$'),
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  subject_type text NOT NULL CHECK (subject_type ~ '^[a-z_]{3,30}$'),
  subject_id   uuid,
  metadata     jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),   -- ids/codes only
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trust_audit_subject_idx ON trust_audit_events (subject_type, subject_id, id);
CREATE INDEX trust_audit_age_idx ON trust_audit_events (created_at);

-- Append-only: the single permitted UPDATE is a foreign key being nulled because the referenced account was deleted.
CREATE FUNCTION wcim_append_only_nullable_refs() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o jsonb := to_jsonb(OLD); n jsonb := to_jsonb(NEW); k text;
BEGIN
  FOR k IN SELECT jsonb_object_keys(n) LOOP
    IF (o -> k) IS DISTINCT FROM (n -> k) AND NOT (k IN ('actor_id','subject_user_id','report_id') AND (n -> k) = 'null'::jsonb) THEN
      RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER trust_audit_no_update BEFORE UPDATE ON trust_audit_events FOR EACH ROW EXECUTE FUNCTION wcim_append_only_nullable_refs();

-- ---------------------------------------------------------------------------------------------------------------------
-- A. Contact verification (email). Phone verification is NOT implemented, so there is no phone column anywhere.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE contact_verifications (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel     text NOT NULL CHECK (channel = 'email'),
  value_hash  text NOT NULL CHECK (value_hash ~ '^[0-9a-f]{64}$'),
  method      text NOT NULL CHECK (method IN ('email_code','oauth_provider')),
  verified_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel)
);

-- One-time codes for contact AND institutional-email verification. code_hash is a salted scrypt string.
CREATE TABLE verification_codes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose        text NOT NULL CHECK (purpose IN ('contact_email','institution_email')),
  institution_id uuid,
  target_hash    text NOT NULL CHECK (target_hash ~ '^[0-9a-f]{64}$'),
  code_hash      text NOT NULL CHECK (code_hash LIKE 'scrypt$%'),
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  consumed_at    timestamptz,
  CONSTRAINT code_expiry_bounded CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 minutes')
);
-- at most one live code per (user, purpose): issuing a new one consumes the old one first
CREATE UNIQUE INDEX verification_codes_live_uq ON verification_codes (user_id, purpose) WHERE consumed_at IS NULL;
CREATE INDEX verification_codes_age_idx ON verification_codes (expires_at);

-- ---------------------------------------------------------------------------------------------------------------------
-- B. Person identity check.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE identity_checks (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status           text NOT NULL CHECK (status IN ('requested','in_review','needs_info','verified','rejected','revoked','expired','withdrawn')),
  method           text CHECK (method IN ('live_video_document_check','in_person_document_check','external_provider')),
  provider         text CHECK (provider IS NULL OR provider ~ '^[a-z0-9_-]{1,32}$'),
  checks           text[] NOT NULL DEFAULT '{}',
  verified_name    text,
  reason_code      text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z_]{3,40}$'),
  reviewer_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  requested_at     timestamptz NOT NULL DEFAULT now(),
  decided_at       timestamptz,
  verified_at      timestamptz,
  expires_at       timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- "verified" is impossible without a method, all three recorded checks, the name that was checked, and an expiry.
  CONSTRAINT identity_verified_has_evidence CHECK (status <> 'verified' OR (
    method IS NOT NULL AND verified_at IS NOT NULL AND expires_at IS NOT NULL AND verified_name IS NOT NULL
    AND checks @> ARRAY['document_viewed_live','person_matches_document','name_matches_profile']::text[]))
);
CREATE INDEX identity_checks_queue_idx ON identity_checks (requested_at) WHERE status IN ('requested','in_review','needs_info');

-- Pointers to evidence held elsewhere (e.g. a review ticket number). Never the evidence itself.
CREATE TABLE verification_evidence_refs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dimension       text NOT NULL CHECK (dimension IN ('identity','affiliation')),
  reference       text NOT NULL CHECK (length(reference) BETWEEN 1 AND 120),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  retention_until timestamptz NOT NULL
);
CREATE INDEX evidence_refs_user_idx ON verification_evidence_refs (user_id);
CREATE INDEX evidence_refs_retention_idx ON verification_evidence_refs (retention_until);

-- History of every verification state change, all dimensions.
CREATE TABLE verification_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dimension   text NOT NULL CHECK (dimension IN ('contact','identity','affiliation')),
  subject_id  uuid,
  event       text NOT NULL CHECK (event ~ '^[a-z_]{3,40}$'),
  from_status text,
  to_status   text NOT NULL,
  actor_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  reason_code text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_events_user_idx ON verification_events (user_id, id DESC);
CREATE TRIGGER verification_events_no_update BEFORE UPDATE ON verification_events FOR EACH ROW EXECUTE FUNCTION wcim_append_only_nullable_refs();

-- ---------------------------------------------------------------------------------------------------------------------
-- C. Institutions and affiliations. Institutions are created by staff only (enforced in the service).
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE institutions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  type       text NOT NULL CHECK (type IN ('university','college','company','professional_organization','other')),
  status     text NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','suspended')),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX institutions_name_uq ON institutions (lower(btrim(name)));
CREATE TABLE institution_domains (
  domain         text PRIMARY KEY CHECK (domain = lower(domain) AND domain ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE
);
CREATE INDEX institution_domains_inst_idx ON institution_domains (institution_id);
CREATE TABLE institution_admins (
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id, user_id)
);
ALTER TABLE verification_codes ADD CONSTRAINT verification_codes_inst_fk FOREIGN KEY (institution_id) REFERENCES institutions(id) ON DELETE CASCADE;

-- Single-use codes an institution administrator hands to a specific person.
CREATE TABLE institution_invite_codes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  relation       text NOT NULL CHECK (relation IN ('student','staff','alumni','employee','member')),
  token_hash     text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  revoked_at     timestamptz,
  CONSTRAINT inst_code_expiry CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days')
);

CREATE TABLE affiliations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  relation       text NOT NULL CHECK (relation IN ('student','staff','alumni','employee','member')),
  method         text NOT NULL CHECK (method IN ('institution_email','institution_invite','admin_confirmation','manual_review')),
  status         text NOT NULL CHECK (status IN ('pending','verified','rejected','revoked','expired','withdrawn')),
  email_hash     text CHECK (email_hash IS NULL OR email_hash ~ '^[0-9a-f]{64}$'),
  claim_note     text CHECK (claim_note IS NULL OR length(claim_note) <= 300),
  is_visible     boolean NOT NULL DEFAULT false,
  reviewer_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  reason_code    text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z_]{3,40}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  verified_at    timestamptz,
  expires_at     timestamptz,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT affiliation_verified_dated CHECK (status <> 'verified' OR (verified_at IS NOT NULL AND expires_at IS NOT NULL)),
  CONSTRAINT affiliation_email_has_hash CHECK (method <> 'institution_email' OR email_hash IS NOT NULL)
);
CREATE UNIQUE INDEX affiliations_one_live_uq ON affiliations (user_id, institution_id) WHERE status IN ('pending','verified');
-- one institutional mailbox can vouch for only ONE account at a time
CREATE UNIQUE INDEX affiliations_email_once_uq ON affiliations (email_hash) WHERE status = 'verified' AND email_hash IS NOT NULL;
CREATE INDEX affiliations_queue_idx ON affiliations (institution_id, created_at) WHERE status = 'pending';

-- A changed display name invalidates anything that was checked against the old name.
CREATE FUNCTION wcim_name_change_revokes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.display_name IS DISTINCT FROM OLD.display_name THEN
    INSERT INTO verification_events (user_id, dimension, event, from_status, to_status, actor_id, reason_code)
      SELECT NEW.id, 'identity', 'auto_revoked', 'verified', 'revoked', NEW.id, 'name_changed' FROM identity_checks WHERE user_id = NEW.id AND status = 'verified';
    UPDATE identity_checks SET status = 'revoked', reason_code = 'name_changed', decided_at = now(), updated_at = now() WHERE user_id = NEW.id AND status = 'verified';
    INSERT INTO verification_events (user_id, dimension, subject_id, event, from_status, to_status, actor_id, reason_code)
      SELECT NEW.id, 'affiliation', id, 'auto_revoked', 'verified', 'revoked', NEW.id, 'name_changed' FROM affiliations WHERE user_id = NEW.id AND status = 'verified' AND method = 'manual_review';
    UPDATE affiliations SET status = 'revoked', reason_code = 'name_changed', updated_at = now() WHERE user_id = NEW.id AND status = 'verified' AND method = 'manual_review';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_name_change_revokes AFTER UPDATE OF display_name ON users FOR EACH ROW EXECUTE FUNCTION wcim_name_change_revokes();

-- ---------------------------------------------------------------------------------------------------------------------
-- Communities. Membership NEVER touches relationships: no trigger, function or service here writes that table.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE communities (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  type                 text NOT NULL CHECK (type IN ('university','college','professional_organization','workplace','alumni_network','local_community')),
  location             text CHECK (location IS NULL OR length(btrim(location)) BETWEEN 1 AND 80),
  description          text NOT NULL CHECK (length(btrim(description)) BETWEEN 10 AND 500),
  membership_rules     text CHECK (membership_rules IS NULL OR length(btrim(membership_rules)) BETWEEN 1 AND 500),
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
  is_verified          boolean NOT NULL DEFAULT false,
  join_method          text NOT NULL CHECK (join_method IN ('open','approval','code','affiliation')),
  institution_id       uuid REFERENCES institutions(id) ON DELETE RESTRICT,
  join_code_hash       text CHECK (join_code_hash IS NULL OR join_code_hash ~ '^[0-9a-f]{64}$'),
  member_count_visible boolean NOT NULL DEFAULT false,
  created_by           uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT community_verified_needs_approval CHECK (NOT is_verified OR status = 'approved'),
  CONSTRAINT community_affiliation_needs_institution CHECK (join_method <> 'affiliation' OR institution_id IS NOT NULL)
);
CREATE UNIQUE INDEX communities_name_uq ON communities (lower(btrim(name))) WHERE status IN ('pending','approved','suspended');
CREATE TABLE community_members (
  community_id    uuid NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin')),
  status          text NOT NULL CHECK (status IN ('pending','active','rejected','removed','left')),
  show_membership boolean NOT NULL DEFAULT false,
  joined_at       timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, user_id)
);
CREATE INDEX community_members_user_idx ON community_members (user_id) WHERE status = 'active';

-- ---------------------------------------------------------------------------------------------------------------------
-- Impersonation reporting, review, restrictions, appeals. Extends the existing reports table.
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE reports DROP CONSTRAINT reports_kind_check;
ALTER TABLE reports ADD CONSTRAINT reports_kind_check CHECK (kind IN ('user','invitation_abuse','impersonation'));
ALTER TABLE reports DROP CONSTRAINT reports_reason_check;
ALTER TABLE reports ADD CONSTRAINT reports_reason_check CHECK (reason IN ('spam','harassment','impersonation','unsafe','other',
  'impersonating_me','fake_identity','duplicate_profile','misleading_affiliation','stolen_photo','deception'));
ALTER TABLE reports DROP CONSTRAINT reports_status_check;
ALTER TABLE reports ADD CONSTRAINT reports_status_check CHECK (status IN ('open','needs_info','reviewed','dismissed','actioned'));
ALTER TABLE reports
  ADD COLUMN evidence_url  text CHECK (evidence_url IS NULL OR (evidence_url ~ '^https://[^[:space:]]+$' AND length(evidence_url) <= 500)),
  ADD COLUMN info_request  text CHECK (info_request IS NULL OR length(info_request) <= 500),
  ADD COLUMN reporter_reply text CHECK (reporter_reply IS NULL OR length(reporter_reply) <= 1000),
  ADD COLUMN resolved_at   timestamptz;
DROP INDEX reports_open_once_uq;
CREATE UNIQUE INDEX reports_open_once_uq ON reports (reporter_id, reported_user_id, kind) WHERE status IN ('open','needs_info');
CREATE INDEX reports_queue_idx ON reports (created_at) WHERE status IN ('open','needs_info');

CREATE TABLE report_notes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id  uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  author_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  note       text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Decision history. Survives account/report deletion with the personal references nulled.
CREATE TABLE moderation_actions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id       uuid REFERENCES reports(id) ON DELETE SET NULL,
  subject_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  action          text NOT NULL CHECK (action IN ('dismiss','request_info','restrict_profile','suspend_temporary','suspend_introductions',
                    'suspend_permanent','remove_affiliation','revoke_identity','lift_restriction')),
  reason          text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  target_id       uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX moderation_actions_subject_idx ON moderation_actions (subject_user_id, created_at DESC);
CREATE INDEX moderation_actions_report_idx ON moderation_actions (report_id);
CREATE TRIGGER moderation_actions_no_update BEFORE UPDATE ON moderation_actions FOR EACH ROW EXECUTE FUNCTION wcim_append_only_nullable_refs();

CREATE TABLE account_restrictions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action_id  uuid NOT NULL REFERENCES moderation_actions(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('restrict_profile','suspend_temporary','suspend_introductions','suspend_permanent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  ends_at    timestamptz,
  lifted_at  timestamptz,
  CONSTRAINT restriction_temp_has_end CHECK ((kind <> 'suspend_temporary') OR ends_at IS NOT NULL),
  CONSTRAINT restriction_permanent_no_end CHECK ((kind <> 'suspend_permanent') OR ends_at IS NULL)
);
CREATE INDEX account_restrictions_live_idx ON account_restrictions (user_id) WHERE lifted_at IS NULL;

CREATE TABLE appeals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_type  text NOT NULL CHECK (subject_type IN ('moderation_action','identity_check')),
  action_id     uuid REFERENCES moderation_actions(id) ON DELETE CASCADE,
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','denied')),
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  CONSTRAINT appeal_subject_shape CHECK ((subject_type = 'moderation_action') = (action_id IS NOT NULL)),
  CONSTRAINT appeal_decided_shape CHECK ((status = 'open') = (decided_at IS NULL))
);
CREATE UNIQUE INDEX appeals_once_per_action_uq ON appeals (action_id) WHERE action_id IS NOT NULL;
CREATE UNIQUE INDEX appeals_open_identity_uq ON appeals (user_id) WHERE subject_type = 'identity_check' AND status = 'open';

CREATE FUNCTION wcim_has_restriction(u uuid, kinds text[]) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM account_restrictions a WHERE a.user_id = u AND a.kind = ANY(kinds) AND a.lifted_at IS NULL AND (a.ends_at IS NULL OR a.ends_at > now()))
$$;
CREATE FUNCTION wcim_suspended(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT wcim_has_restriction(u, ARRAY['suspend_temporary','suspend_permanent'])
$$;

-- Defence in depth: whatever the service does, a restricted party can never create or advance an introduction. Declines/cancels stay possible.
CREATE FUNCTION wcim_intro_restriction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.status IN ('pending_target','accepted'))
     AND (wcim_has_restriction(NEW.requester_id, ARRAY['suspend_temporary','suspend_permanent','suspend_introductions'])
       OR wcim_has_restriction(NEW.connector_id, ARRAY['suspend_temporary','suspend_permanent','suspend_introductions'])
       OR wcim_has_restriction(NEW.target_id,    ARRAY['suspend_temporary','suspend_permanent','suspend_introductions'])) THEN
    RAISE EXCEPTION 'a party to this introduction is restricted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER introduction_restriction_guard BEFORE INSERT OR UPDATE ON introduction_requests FOR EACH ROW EXECUTE FUNCTION wcim_intro_restriction_guard();

-- A permanently suspended account cannot be laundered by deleting it and registering the same email again (2 year retention).
CREATE TABLE banned_identifiers (
  email_hash text PRIMARY KEY CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE FUNCTION wcim_keep_ban_on_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF wcim_has_restriction(OLD.id, ARRAY['suspend_permanent']) THEN
    INSERT INTO banned_identifiers (email_hash, expires_at) VALUES (encode(sha256(convert_to(OLD.email, 'UTF8')), 'hex'), now() + interval '2 years')
      ON CONFLICT (email_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at;
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER users_keep_ban BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION wcim_keep_ban_on_delete();
CREATE FUNCTION wcim_refuse_banned() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM banned_identifiers b WHERE b.email_hash = encode(sha256(convert_to(NEW.email, 'UTF8')), 'hex') AND b.expires_at > now()) THEN
    RAISE EXCEPTION 'email unavailable' USING ERRCODE = 'unique_violation';  -- same answer as "already registered"
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_refuse_banned BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION wcim_refuse_banned();

-- Suspended accounts stop counting as trusted-graph participants (definition otherwise identical to 0008).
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
  AND NOT wcim_users_blocked(r.source_user_id, r.target_user_id)
  AND NOT wcim_suspended(r.source_user_id) AND NOT wcim_suspended(r.target_user_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- Invitation links and off-network introduction requests. A non-member NEVER gets a users row, profile or contact record.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE offnet_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  connector_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_name     text CHECK (target_name IS NULL OR length(btrim(target_name)) BETWEEN 2 AND 80),
  target_context  text CHECK (target_context IS NULL OR length(btrim(target_context)) BETWEEN 1 AND 160),
  message         text CHECK (message IS NULL OR length(btrim(message)) BETWEEN 1 AND 1000),
  status          text NOT NULL DEFAULT 'pending_connector' CHECK (status IN ('pending_connector','connector_accepted','target_joined','introduced','connector_declined','target_declined','cancelled','expired')),
  target_user_id  uuid REFERENCES users(id) ON DELETE SET NULL,    -- set only when the invited person signs in and ACCEPTS
  introduction_id uuid REFERENCES introduction_requests(id) ON DELETE SET NULL,
  invites_issued  integer NOT NULL DEFAULT 0 CHECK (invites_issued BETWEEN 0 AND 3),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  closed_at       timestamptz,
  CONSTRAINT offnet_distinct CHECK (requester_id <> connector_id),
  CONSTRAINT offnet_expiry CHECK (expires_at > created_at AND expires_at <= created_at + interval '60 days'),
  CONSTRAINT offnet_closed_shape CHECK ((status IN ('introduced','connector_declined','target_declined','cancelled','expired')) = (closed_at IS NOT NULL))
);
CREATE INDEX offnet_requester_idx ON offnet_requests (requester_id, created_at DESC);
CREATE INDEX offnet_connector_idx ON offnet_requests (connector_id, created_at DESC);
CREATE INDEX offnet_due_idx ON offnet_requests (expires_at) WHERE closed_at IS NULL;

-- Terminal is terminal, and the connector must consent before anything else can happen.
CREATE FUNCTION wcim_offnet_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.requester_id <> OLD.requester_id OR NEW.connector_id <> OLD.connector_id THEN
    RAISE EXCEPTION 'off-network parties are immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.closed_at IS NOT NULL AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'off-network request is closed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'pending_connector'  AND NEW.status IN ('connector_accepted','connector_declined','cancelled','expired'))
    OR (OLD.status = 'connector_accepted' AND NEW.status IN ('target_joined','connector_declined','target_declined','cancelled','expired'))
    OR (OLD.status = 'target_joined'      AND NEW.status IN ('introduced','connector_declined','target_declined','cancelled','expired'))) THEN
    RAISE EXCEPTION 'illegal off-network transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER offnet_guard BEFORE UPDATE ON offnet_requests FOR EACH ROW EXECUTE FUNCTION wcim_offnet_guard();

CREATE TABLE invite_links (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind             text NOT NULL CHECK (kind IN ('personal','offnet')),
  offnet_id        uuid REFERENCES offnet_requests(id) ON DELETE CASCADE,
  token_hash       text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  max_uses         integer NOT NULL CHECK (max_uses BETWEEN 1 AND 10),
  use_count        integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz,
  CONSTRAINT link_expiry CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days'),
  CONSTRAINT link_uses CHECK (use_count >= 0 AND use_count <= max_uses),
  CONSTRAINT link_shape CHECK ((kind = 'offnet') = (offnet_id IS NOT NULL) AND (kind <> 'offnet' OR max_uses = 1))
);
CREATE INDEX invite_links_owner_idx ON invite_links (owner_id, created_at DESC);
CREATE UNIQUE INDEX invite_links_one_live_offnet_uq ON invite_links (offnet_id) WHERE offnet_id IS NOT NULL AND revoked_at IS NULL AND use_count = 0;

CREATE FUNCTION wcim_invite_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_id <> OLD.owner_id OR NEW.kind <> OLD.kind OR NEW.token_hash <> OLD.token_hash OR NEW.max_uses <> OLD.max_uses
     OR NEW.expires_at <> OLD.expires_at OR NEW.offnet_id IS DISTINCT FROM OLD.offnet_id THEN
    RAISE EXCEPTION 'invitation link is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN RAISE EXCEPTION 'revoked links stay revoked' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.use_count < OLD.use_count THEN RAISE EXCEPTION 'use_count cannot decrease' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invite_links_guard BEFORE UPDATE ON invite_links FOR EACH ROW EXECUTE FUNCTION wcim_invite_link_guard();

-- Attribution: who responded to which link, and whether the account was created after the link (a real conversion).
CREATE TABLE invite_redemptions (
  invite_id   uuid NOT NULL REFERENCES invite_links(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outcome     text NOT NULL CHECK (outcome IN ('accepted','declined')),
  new_account boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (invite_id, user_id)
);
CREATE INDEX invite_redemptions_user_idx ON invite_redemptions (user_id);

-- ---------------------------------------------------------------------------------------------------------------------
-- Outcomes: did the introduction connect the CORRECT people? Reported by the requester and the target only.
-- ---------------------------------------------------------------------------------------------------------------------
CREATE TABLE introduction_outcomes (
  request_id uuid NOT NULL REFERENCES introduction_requests(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outcome    text NOT NULL CHECK (outcome IN ('connected','wrong_person','no_contact')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, user_id)
);

-- Aggregate counters only: no user ids, no search terms.
CREATE TABLE metric_daily (
  day    date NOT NULL,
  metric text NOT NULL CHECK (metric ~ '^[a-z_]{3,40}$'),
  n      bigint NOT NULL DEFAULT 0 CHECK (n >= 0),
  PRIMARY KEY (day, metric)
);

-- Shared fixed-window rate limits so several API instances enforce ONE ceiling. Keys are hashed.
CREATE TABLE rate_limit_buckets (
  key      text PRIMARY KEY CHECK (key ~ '^[0-9a-f]{64}$'),
  n        integer NOT NULL,
  reset_at timestamptz NOT NULL
);
CREATE INDEX rate_limit_buckets_reset_idx ON rate_limit_buckets (reset_at);

COMMIT;
