-- Supabase only. Apply AFTER database/migrations/0013_avatar_uploads.sql.
-- RLS on + no policies: only the API (table owner) can read or write uploaded photos.
ALTER TABLE user_avatars ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON user_avatars FROM %I', r); END IF;
  END LOOP;
END $$;
