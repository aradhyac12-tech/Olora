-- 0063: the server fetches the official certificate lists by itself. One row remembers the last try, so that a server that restarts often does not ask again and again.
CREATE TABLE chip_updates (one boolean PRIMARY KEY DEFAULT true CHECK (one), tried_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, result jsonb NOT NULL DEFAULT '{}'::jsonb);
ALTER TABLE chip_updates ENABLE ROW LEVEL SECURITY; -- no policy: only the API's own role reads it
