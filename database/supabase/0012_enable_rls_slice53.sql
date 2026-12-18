-- Supabase only. Apply AFTER database/migrations/0011_trust_network.sql.
-- RLS on + NO policies = the public anon / authenticated Data API roles cannot read or write these tables. The API connects as the table owner.
ALTER TABLE staff_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE trust_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_evidence_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE verification_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE institutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_invite_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE affiliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE communities ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE moderation_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_restrictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE appeals ENABLE ROW LEVEL SECURITY;
ALTER TABLE banned_identifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE offnet_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE invite_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE invite_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE introduction_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE metric_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_buckets ENABLE ROW LEVEL SECURITY;

-- Re-assert RLS on every earlier table too (idempotent): 0007 names tables that 0008 removed, so on a fresh setup it fails part-way.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE external_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE relationship_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE relationship_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE introduction_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE introduction_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE relationship_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mutation_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE instagram_oauth_states ENABLE ROW LEVEL SECURITY;

-- SECURITY FIX (pre-existing since 0006): a view runs with its OWNER's rights, so RLS on the base tables did not protect
-- wcim_trusted_relationships — the whole trusted graph was readable through the Data API wherever the default grants apply.
ALTER VIEW wcim_trusted_relationships SET (security_invoker = true);

-- Belt and braces: the Data API roles need nothing in this schema at all.
DO $$
DECLARE r text; f regprocedure;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname LIKE 'wcim\_%' LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, %I', f, r);
      END LOOP;
    END IF;
  END LOOP;
END $$;
