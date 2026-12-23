-- 0057: one event record for in-app, push and email. Adds: email choice and unsubscribe key, bounce/complaint suppression, provider delivery result, and community membership events.
-- Additive. The API of the previous release keeps working on this schema, and this API keeps working (without these features) on the previous one.
ALTER TABLE notification_prefs ADD COLUMN IF NOT EXISTS email_updates boolean NOT NULL DEFAULT true;
ALTER TABLE notification_prefs ADD COLUMN IF NOT EXISTS email_key uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS notification_prefs_email_key ON notification_prefs (email_key);

-- What the mail provider reported after accepting a message. email_outcome keeps meaning "what we did".
ALTER TABLE notification_outbox ADD COLUMN IF NOT EXISTS email_delivery text CHECK (email_delivery IN ('delivered','bounced','complained'));
CREATE INDEX IF NOT EXISTS outbox_email_message_idx ON notification_outbox (email_message_id) WHERE email_message_id IS NOT NULL;

-- Addresses that bounced for good or reported a message as spam. Only a hash is kept.
CREATE TABLE IF NOT EXISTS email_suppressions (
  address_hash text PRIMARY KEY CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  reason       text NOT NULL CHECK (reason IN ('bounced','complained')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
DO $$ DECLARE r text; BEGIN
  ALTER TABLE email_suppressions ENABLE ROW LEVEL SECURITY;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON email_suppressions FROM %I', r); END IF;
  END LOOP; END $$;

-- Community events belong to no introduction request.
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined'));
