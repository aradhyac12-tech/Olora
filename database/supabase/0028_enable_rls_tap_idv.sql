-- Supabase only. Apply AFTER database/migrations/0050_identity_verification.sql (and 0048 for tap_exchanges). Found missing during the 0053 inventory:
-- 0048 and 0050 created tables with no row level security, so Supabase's Data API could have exposed them. RLS on, no policies, no grants for anon / authenticated.
ALTER TABLE IF EXISTS tap_exchanges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE tap_exchanges FROM PUBLIC;
ALTER TABLE IF EXISTS idv_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE idv_attempts FROM PUBLIC;
ALTER TABLE IF EXISTS idv_result_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE idv_result_nonces FROM PUBLIC;
DO $$
DECLARE r text; t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tap_exchanges','idv_attempts','idv_result_nonces'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', t, r); END IF;
    END LOOP;
  END LOOP;
END $$;
