BEGIN;
DELETE FROM notification_outbox WHERE event_type = 'app_problem';
ALTER TABLE notification_outbox DROP CONSTRAINT outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined','check_decided','check_waiting'));
DROP TABLE app_problem_reports; DROP TABLE app_problems;
COMMIT;
