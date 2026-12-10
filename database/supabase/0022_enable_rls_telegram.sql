-- Supabase only. Apply AFTER database/migrations/0026_telegram_links_unique.sql (and 0025).
-- RLS on, no policies, and no grants for the Data API roles: only the API (table owner) can read or write Telegram links.
ALTER TABLE telegram_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE telegram_links FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE telegram_links FROM %I', r); END IF;
  END LOOP;
END $$;
