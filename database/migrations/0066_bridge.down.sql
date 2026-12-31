-- Rollback of 0066. DESTRUCTIVE: every conversation, message, proposal and message-report excerpt is deleted. Never run on production data without a backup.
BEGIN;
DROP TRIGGER IF EXISTS blocks_close_chat ON blocks;
DROP TRIGGER IF EXISTS relationships_close_chat ON relationships;
DELETE FROM notification_outbox WHERE event_type IN ('message_received','activity_proposed','activity_accepted','activity_declined','activity_rescheduled','activity_cancelled');
ALTER TABLE notification_outbox DROP CONSTRAINT IF EXISTS outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined','check_decided','check_waiting'));
DROP TABLE IF EXISTS report_messages, activity_confirmations, activity_proposals, messages, conversation_participants, conversations, chat_closures;
DELETE FROM reports WHERE kind = 'message';
ALTER TABLE reports DROP CONSTRAINT reports_kind_check;
ALTER TABLE reports ADD CONSTRAINT reports_kind_check CHECK (kind IN ('user','invitation_abuse','impersonation'));
DROP FUNCTION IF EXISTS wcim_chat_basis(uuid, uuid);
DROP FUNCTION IF EXISTS wcim_chat_close();
DROP FUNCTION IF EXISTS wcim_participant_guard();
COMMIT;
