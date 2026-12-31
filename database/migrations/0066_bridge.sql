-- OLOra Bridge: private one-to-one conversations and small activity proposals.
-- Depends on 0001, 0002 (introductions), 0006 (blocks, reports), 0011, 0058 (restrictions, request-less notices). Idempotent is not needed: run once.
-- Who may talk is decided in ONE place, wcim_chat_basis(). Content never leaves these tables: not in notices, audit, metrics or logs.
BEGIN;

CREATE TABLE conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_lo         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_hi         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Set when an accepted introduction between the two made them eligible. Outlives the introduction row, which retention removes.
  introduced_at   timestamptz,
  introduced_by   uuid REFERENCES users(id) ON DELETE SET NULL,          -- shown as context only; gives the connector NO access
  last_message_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversation_pair_order CHECK (user_lo < user_hi),
  CONSTRAINT conversation_once UNIQUE (user_lo, user_hi)
);
CREATE INDEX conversations_hi_idx ON conversations (user_hi);

CREATE TABLE conversation_participants (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id    bigint NOT NULL DEFAULT 0,
  cleared_before_id bigint NOT NULL DEFAULT 0,                           -- "delete for me": messages up to here are hidden from this person only
  hidden          boolean NOT NULL DEFAULT false,                        -- removed from this person's inbox until something new arrives
  muted           boolean NOT NULL DEFAULT false,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX conversation_participants_user_idx ON conversation_participants (user_id);

-- A participant row can only be one of the two people of its conversation.
CREATE FUNCTION wcim_participant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = NEW.conversation_id AND NEW.user_id IN (c.user_lo, c.user_hi)) THEN
    RAISE EXCEPTION 'not a participant of this conversation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER conversation_participants_guard BEFORE INSERT OR UPDATE OF conversation_id, user_id ON conversation_participants FOR EACH ROW EXECUTE FUNCTION wcim_participant_guard();

CREATE TABLE messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,       -- the order of a conversation: inserts hold its row lock
  conversation_id uuid NOT NULL,
  sender_id       uuid NOT NULL,
  client_id       uuid NOT NULL,                                         -- chosen by the sender's device: a retry is the same message
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (conversation_id, sender_id) REFERENCES conversation_participants (conversation_id, user_id) ON DELETE CASCADE,
  CONSTRAINT message_once UNIQUE (sender_id, client_id)
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, id);

CREATE TABLE activity_proposals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL,
  proposer_id     uuid NOT NULL,
  client_id       uuid NOT NULL,
  activity        text NOT NULL CHECK (activity IN ('coffee','study','walk','call','discussion','custom')),
  custom_label    text CHECK (custom_label IS NULL OR length(custom_label) BETWEEN 1 AND 60),
  starts_at       timestamptz NOT NULL,
  time_zone       text NOT NULL CHECK (length(time_zone) BETWEEN 1 AND 64),
  venue           text CHECK (venue IS NULL OR length(venue) BETWEEN 1 AND 120),
  note            text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 300),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','cancelled','expired')),
  awaiting_id     uuid REFERENCES users(id) ON DELETE CASCADE,           -- who must answer the current offer
  revision        integer NOT NULL DEFAULT 1 CHECK (revision >= 1),      -- an answer names the offer it answers
  decided_by      uuid REFERENCES users(id) ON DELETE SET NULL,          -- who accepted, declined or cancelled
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (conversation_id, proposer_id) REFERENCES conversation_participants (conversation_id, user_id) ON DELETE CASCADE,
  CONSTRAINT proposal_once UNIQUE (proposer_id, client_id),
  CONSTRAINT proposal_custom CHECK ((activity = 'custom') = (custom_label IS NOT NULL)),
  CONSTRAINT proposal_awaiting CHECK ((status = 'pending') = (awaiting_id IS NOT NULL))
);
CREATE INDEX activity_proposals_conversation_idx ON activity_proposals (conversation_id, created_at);
CREATE INDEX activity_proposals_open_idx ON activity_proposals (expires_at) WHERE status = 'pending';

-- "Did you meet?" Each person answers for themselves. Never derived from location.
CREATE TABLE activity_confirmations (
  proposal_id uuid NOT NULL REFERENCES activity_proposals(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  met         boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (proposal_id, user_id)
);

-- When a pair was last separated (block, or a confirmed connection ended). Anything that made them eligible before this no longer counts.
CREATE TABLE chat_closures (
  user_lo   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_hi   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_lo, user_hi)
);
CREATE INDEX chat_closures_hi_idx ON chat_closures (user_hi);

CREATE FUNCTION wcim_chat_close() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a uuid; b uuid;
BEGIN
  IF TG_TABLE_NAME = 'blocks' THEN a := NEW.blocker_user_id; b := NEW.blocked_user_id;
  ELSE a := NEW.source_user_id; b := NEW.target_user_id; END IF;
  INSERT INTO chat_closures (user_lo, user_hi, closed_at) VALUES (LEAST(a, b), GREATEST(a, b), now())
    ON CONFLICT (user_lo, user_hi) DO UPDATE SET closed_at = now();
  -- Plans that have not happened yet end with the relationship they were made in.
  UPDATE activity_proposals p SET status = 'cancelled', awaiting_id = NULL, updated_at = now()
    FROM conversations c WHERE c.id = p.conversation_id AND c.user_lo = LEAST(a, b) AND c.user_hi = GREATEST(a, b)
     AND (p.status = 'pending' OR (p.status = 'accepted' AND p.starts_at > now()));
  RETURN NULL;
END $$;
CREATE TRIGGER blocks_close_chat AFTER INSERT ON blocks FOR EACH ROW EXECUTE FUNCTION wcim_chat_close();
CREATE TRIGGER relationships_close_chat AFTER UPDATE OF revoked_at ON relationships FOR EACH ROW
  WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL AND OLD.verification_status = 'confirmed') EXECUTE FUNCTION wcim_chat_close();

-- Blocks and endings that happened before this migration.
INSERT INTO chat_closures (user_lo, user_hi, closed_at)
  SELECT LEAST(x.a, x.b), GREATEST(x.a, x.b), max(x.at) FROM (
    SELECT blocker_user_id AS a, blocked_user_id AS b, created_at AS at FROM blocks
    UNION ALL SELECT source_user_id, target_user_id, revoked_at FROM relationships WHERE revoked_at IS NOT NULL AND confirmed_at IS NOT NULL
  ) x GROUP BY 1, 2;

-- THE authorization policy. 'connection' = a live connection both confirmed. 'introduction' = an accepted introduction between exactly these two
-- (requester and target; never the connector), newer than any separation. NULL = no new messages or proposals.
-- A pending or declined introduction gives nothing. A block or a suspension on either side overrides everything.
CREATE FUNCTION wcim_chat_basis(a uuid, b uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN a = b THEN NULL
    WHEN (SELECT count(*) FROM users u WHERE u.id IN (a, b) AND u.account_status = 'active') <> 2 THEN NULL
    WHEN wcim_users_blocked(a, b) OR wcim_suspended(a) OR wcim_suspended(b) THEN NULL
    WHEN EXISTS (SELECT 1 FROM relationships r
                  WHERE ((r.source_user_id = a AND r.target_user_id = b) OR (r.source_user_id = b AND r.target_user_id = a))
                    AND r.direction = 'mutual' AND r.verification_status = 'confirmed' AND r.revoked_at IS NULL
                    AND (r.expires_at IS NULL OR r.expires_at > now())
                    AND r.relationship_type IN ('acquaintance','colleague','classmate','family','community_member')) THEN 'connection'
    WHEN GREATEST(
           (SELECT max(i.decided_at) FROM introduction_requests i WHERE i.status = 'accepted'
               AND ((i.requester_id = a AND i.target_id = b) OR (i.requester_id = b AND i.target_id = a))),
           (SELECT c.introduced_at FROM conversations c WHERE c.user_lo = LEAST(a, b) AND c.user_hi = GREATEST(a, b))
         ) > coalesce((SELECT k.closed_at FROM chat_closures k WHERE k.user_lo = LEAST(a, b) AND k.user_hi = GREATEST(a, b)), '-infinity') THEN 'introduction'
    ELSE NULL END
$$;

-- A reported message is copied to its report, so the evidence does not depend on the conversation. Moderators see these rows and no other message.
ALTER TABLE reports DROP CONSTRAINT reports_kind_check;
ALTER TABLE reports ADD CONSTRAINT reports_kind_check CHECK (kind IN ('user','invitation_abuse','impersonation','message'));
CREATE TABLE report_messages (
  report_id   uuid NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  message_id  bigint REFERENCES messages(id) ON DELETE SET NULL,
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  sent_at     timestamptz NOT NULL,
  reported_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX report_messages_once ON report_messages (report_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX report_messages_report_idx ON report_messages (report_id);
CREATE INDEX report_messages_message_idx ON report_messages (message_id);

-- Notices about a conversation carry only its id.
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined','check_decided','check_waiting',
  'message_received','activity_proposed','activity_accepted','activity_declined','activity_rescheduled','activity_cancelled'));

-- Supabase: the Data API must never reach these. Row level security on, no policies, no rights for its public roles.
DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['conversations','conversation_participants','messages','activity_proposals','activity_confirmations','chat_closures','report_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t); EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', t);
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', t, r); END IF;
    END LOOP;
  END LOOP;
END $$;

COMMIT;
