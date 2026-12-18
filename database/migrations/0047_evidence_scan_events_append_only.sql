-- The scan history is an audit trail: nothing may edit or erase a row. Mirrors verification_reviews (0038).
-- The only permitted removal is a cascade from deleting the evidence row or the account (pg_trigger_depth() > 1).
CREATE TRIGGER evidence_scan_events_no_update BEFORE UPDATE ON evidence_scan_events FOR EACH ROW EXECUTE FUNCTION wcim_append_only_nullable_refs();
CREATE TRIGGER evidence_scan_events_no_delete BEFORE DELETE ON evidence_scan_events FOR EACH ROW EXECUTE FUNCTION wcim_no_delete();

-- The retention job (growth/retention.ts) purges verification, moderation and trust-audit history only after 730 days or more. A recent audit row can therefore never be deleted,
-- not even by the application login; only history older than one year (or a cascade from deleting the account) can go.
CREATE OR REPLACE FUNCTION wcim_no_early_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF pg_trigger_depth() > 1 OR OLD.created_at < now() - interval '365 days' THEN RETURN OLD; END IF;
  RAISE EXCEPTION '% rows younger than one year cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'check_violation'; END $$;
CREATE TRIGGER verification_events_no_early_delete BEFORE DELETE ON verification_events FOR EACH ROW EXECUTE FUNCTION wcim_no_early_delete();
CREATE TRIGGER trust_audit_no_early_delete BEFORE DELETE ON trust_audit_events FOR EACH ROW EXECUTE FUNCTION wcim_no_early_delete();
CREATE TRIGGER moderation_actions_no_early_delete BEFORE DELETE ON moderation_actions FOR EACH ROW EXECUTE FUNCTION wcim_no_early_delete();
