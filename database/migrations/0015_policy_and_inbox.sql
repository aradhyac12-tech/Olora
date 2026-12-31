-- 0015_policy_and_inbox.sql — recorded acceptance of the terms (with an 18+ confirmation) and a read mark for in-app notifications. Depends on 0013.
BEGIN;

CREATE TABLE policy_acceptances (
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version         text NOT NULL CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  adult_confirmed boolean NOT NULL CHECK (adult_confirmed), -- a self-declaration, not an age check
  accepted_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, version)
);

ALTER TABLE notification_outbox ADD COLUMN read_at timestamptz;
CREATE INDEX outbox_recipient_idx ON notification_outbox (recipient_user_id, id DESC);

COMMIT;
