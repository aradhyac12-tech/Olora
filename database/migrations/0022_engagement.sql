-- 0022_engagement.sql — what an introduction is for, and what a person chooses to publish so others can find them for a reason. Depends on 0002, 0011.
-- Additive and reversible. Nothing here changes who may introduce whom.
BEGIN;
ALTER TABLE introduction_requests
  ADD COLUMN purpose text CHECK (purpose IS NULL OR purpose IN ('meet','career','mentorship','business','education','collaboration','advice','other'));

-- Everything is self-declared and OPTIONAL. Each part has its own switch and is hidden until its owner shows it.
CREATE TABLE profile_discovery (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  skills       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 10),
  interests    text[] NOT NULL DEFAULT '{}' CHECK (cardinality(interests) <= 10),
  can_help     text CHECK (can_help IS NULL OR length(can_help) BETWEEN 1 AND 300),
  wants_to_meet text CHECK (wants_to_meet IS NULL OR length(wants_to_meet) BETWEEN 1 AND 300),
  show_skills     boolean NOT NULL DEFAULT false,
  show_interests  boolean NOT NULL DEFAULT false,
  show_can_help   boolean NOT NULL DEFAULT false,
  show_wants      boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX profile_discovery_skills_idx ON profile_discovery USING gin (skills) WHERE show_skills;
CREATE INDEX profile_discovery_interests_idx ON profile_discovery USING gin (interests) WHERE show_interests;
COMMIT;
