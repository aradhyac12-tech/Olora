-- Supabase only. Apply AFTER 0008_usernames_instagram.sql. RLS on + NO policies = the public anon key cannot touch the table via the Data API.
ALTER TABLE instagram_oauth_states ENABLE ROW LEVEL SECURITY;
