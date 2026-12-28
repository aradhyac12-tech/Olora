-- 0066: crashes and failures that the app reports by itself, read by administrators inside Olora. Adds two tables and one notice; changes no existing row. Safe to run twice.
BEGIN;
-- One row per kind of problem, however many phones have it.
CREATE TABLE IF NOT EXISTS app_problems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL UNIQUE CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  kind text NOT NULL CHECK (kind IN ('crash','freeze','error','blank','load','server','check')),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  total integer NOT NULL DEFAULT 1 CHECK (total > 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','fixed')),
  build text CHECK (build IS NULL OR length(build) <= 80),          -- the newest web version that had it; reports from this one do not open a fixed problem again
  first_at timestamptz NOT NULL DEFAULT now(), last_at timestamptz NOT NULL DEFAULT now(),
  told_at timestamptz, fixed_at timestamptz, fixed_by uuid REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS app_problems_open_idx ON app_problems (last_at DESC) WHERE status = 'open';
-- The newest reports of each problem. No name, message, number or address of a member: the app and the server both take such things out first.
CREATE TABLE IF NOT EXISTS app_problem_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  problem_id uuid NOT NULL REFERENCES app_problems(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,               -- null: nobody was signed in
  details jsonb NOT NULL CHECK (length(details::text) <= 20000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_problem_reports_idx ON app_problem_reports (problem_id, created_at DESC);
CREATE INDEX IF NOT EXISTS app_problem_reports_user_idx ON app_problem_reports (user_id);
ALTER TABLE app_problems ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_problem_reports ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE r text; t text; BEGIN FOREACH t IN ARRAY ARRAY['app_problems','app_problem_reports'] LOOP EXECUTE format('REVOKE ALL ON TABLE %I FROM PUBLIC', t);
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', t, r); END IF; END LOOP; END LOOP; END $$;
ALTER TABLE notification_outbox DROP CONSTRAINT outbox_requestless_events;
ALTER TABLE notification_outbox ADD CONSTRAINT outbox_requestless_events CHECK (request_id IS NOT NULL OR event_type IN ('welcome','connection_confirmed','connection_requested','connection_declined','community_request','community_approved','community_declined','check_decided','check_waiting','app_problem'));
COMMIT;
