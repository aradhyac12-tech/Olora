DROP TRIGGER IF EXISTS evidence_scan_events_no_update ON evidence_scan_events;
DROP TRIGGER IF EXISTS evidence_scan_events_no_delete ON evidence_scan_events;
DROP TRIGGER IF EXISTS verification_events_no_early_delete ON verification_events;
DROP TRIGGER IF EXISTS trust_audit_no_early_delete ON trust_audit_events;
DROP TRIGGER IF EXISTS moderation_actions_no_early_delete ON moderation_actions;
DROP FUNCTION IF EXISTS wcim_no_early_delete();
