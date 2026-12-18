-- 0054: a worldwide university DIRECTORY. A university is only a profile attribute: nothing here proves enrolment, recognition or trust.
-- Built on the existing `institutions` table (names, aliases, country, website and external ids were already there), so no institution is lost
-- and nothing is duplicated. Nothing is dropped: the old verification tables stay in place, unused, until a later migration removes them after review.
DO $x$ BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'pg_trgm unavailable: directory search falls back to prefix and substring matching';
END $x$;

ALTER TABLE institutions
  ADD COLUMN IF NOT EXISTS country_name text CHECK (country_name IS NULL OR length(country_name) <= 100),
  ADD COLUMN IF NOT EXISTS region text CHECK (region IS NULL OR length(region) <= 120),
  ADD COLUMN IF NOT EXISTS category text CHECK (category IS NULL OR category IN ('university','technical','medical','applied_sciences','college','specialised','distance','other')),
  ADD COLUMN IF NOT EXISTS ownership text CHECK (ownership IS NULL OR ownership IN ('public','private','other')),
  ADD COLUMN IF NOT EXISTS lifecycle text NOT NULL DEFAULT 'active' CHECK (lifecycle IN ('active','closed','merged')),
  ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES institutions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS name_norm text,
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;
UPDATE institutions SET name_norm = lower(btrim(name)) WHERE name_norm IS NULL;

-- The same name exists in different countries ("National University", "Islamic University"): one name per country, not one per planet.
DROP INDEX IF EXISTS institutions_name_uq;
CREATE UNIQUE INDEX IF NOT EXISTS institutions_name_country_uq ON institutions (lower(btrim(name)), coalesce(country, '--'));
CREATE INDEX IF NOT EXISTS institutions_country_name_idx ON institutions (country, name_norm text_pattern_ops) WHERE active AND status = 'approved' AND lifecycle = 'active';
CREATE INDEX IF NOT EXISTS institution_aliases_prefix_idx ON institution_aliases (alias_norm text_pattern_ops);
DO $x$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX IF NOT EXISTS institutions_name_trgm ON institutions USING gin (name_norm gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS institution_aliases_trgm ON institution_aliases USING gin (alias_norm gin_trgm_ops);
  END IF;
END $x$;

-- Where each record came from, per source, so a record can be re-synchronised and a disagreement traced.
CREATE TABLE IF NOT EXISTS directory_sources (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  source        text NOT NULL CHECK (source ~ '^[a-z0-9_]{2,30}$'),
  source_id     text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  licence       text NOT NULL CHECK (length(licence) BETWEEN 2 AND 80),
  first_seen    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT directory_sources_once UNIQUE (source, source_id)
);
CREATE INDEX IF NOT EXISTS directory_sources_inst_idx ON directory_sources (institution_id);

CREATE TABLE IF NOT EXISTS directory_import_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source      text NOT NULL CHECK (source ~ '^[a-z0-9_]{2,30}$'),
  licence     text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed')),
  seen int NOT NULL DEFAULT 0, inserted int NOT NULL DEFAULT 0, updated int NOT NULL DEFAULT 0, unchanged int NOT NULL DEFAULT 0, rejected int NOT NULL DEFAULT 0, review int NOT NULL DEFAULT 0,
  error       text CHECK (error IS NULL OR length(error) <= 500)
);
-- A record that could not be imported, with the reason. Kept so nothing disappears silently.
CREATE TABLE IF NOT EXISTS directory_import_rejects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run_id bigint NOT NULL REFERENCES directory_import_runs(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (length(reason) <= 120), record jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS directory_rejects_run_idx ON directory_import_rejects (run_id);
-- Ambiguous matches: the importer will not guess. An administrator decides.
CREATE TABLE IF NOT EXISTS directory_review (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run_id bigint REFERENCES directory_import_runs(id) ON DELETE SET NULL,
  source text NOT NULL, record jsonb NOT NULL, candidate_ids uuid[] NOT NULL DEFAULT '{}', reason text NOT NULL CHECK (length(reason) <= 120),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','merged','created','dismissed')), decided_by uuid REFERENCES users(id) ON DELETE SET NULL, decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS directory_review_open_idx ON directory_review (id) WHERE status = 'open';

-- A member says "my university is missing". It is a request, never a record: nothing becomes a directory entry until an administrator approves it.
CREATE TABLE IF NOT EXISTS directory_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 160), country char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  website text NOT NULL CHECK (website ~ '^https://[^[:space:]]+$' AND length(website) <= 300),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), institution_id uuid REFERENCES institutions(id) ON DELETE SET NULL,
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS directory_submissions_pending_idx ON directory_submissions (created_at) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS directory_submissions_once ON directory_submissions (user_id, lower(btrim(name)), country) WHERE status = 'pending';

-- What a member says about themselves. NOT verified: there is no status, badge or evidence here by design.
CREATE TABLE IF NOT EXISTS profile_universities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
  programme text CHECK (programme IS NULL OR length(btrim(programme)) BETWEEN 2 AND 120), faculty text CHECK (faculty IS NULL OR length(btrim(faculty)) BETWEEN 2 AND 120),
  department text CHECK (department IS NULL OR length(btrim(department)) BETWEEN 2 AND 120),
  start_year smallint CHECK (start_year BETWEEN 1900 AND 2100), end_year smallint CHECK (end_year BETWEEN 1900 AND 2100), current boolean NOT NULL DEFAULT false,
  visible boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profile_univ_years CHECK (end_year IS NULL OR start_year IS NULL OR end_year >= start_year),
  CONSTRAINT profile_univ_current CHECK (NOT current OR end_year IS NULL));
CREATE INDEX IF NOT EXISTS profile_univ_user_idx ON profile_universities (user_id);
CREATE INDEX IF NOT EXISTS profile_univ_inst_idx ON profile_universities (institution_id) WHERE visible;

-- Existing selections become profile entries. Their hierarchy names are copied as plain text; verification state is deliberately NOT carried over.
-- Visibility follows what the person had chosen (show_institution); a private selection stays private.
INSERT INTO profile_universities (user_id, institution_id, programme, faculty, department, start_year, end_year, current, visible, created_at)
SELECT e.user_id, e.institution_id, p.name, f.name, d.name, e.start_year, e.completion_year, (e.affiliation_type = 'current' AND e.completion_year IS NULL), e.show_institution, e.created_at
  FROM education_records e
  LEFT JOIN institution_programmes p ON p.id = e.programme_id LEFT JOIN institution_faculties f ON f.id = e.faculty_id LEFT JOIN institution_departments d ON d.id = e.department_id
 WHERE NOT EXISTS (SELECT 1 FROM profile_universities x WHERE x.user_id = e.user_id AND x.institution_id = e.institution_id);

ALTER TABLE directory_sources ENABLE ROW LEVEL SECURITY; ALTER TABLE directory_import_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE directory_import_rejects ENABLE ROW LEVEL SECURITY;
ALTER TABLE directory_review ENABLE ROW LEVEL SECURITY; ALTER TABLE directory_submissions ENABLE ROW LEVEL SECURITY; ALTER TABLE profile_universities ENABLE ROW LEVEL SECURITY;
