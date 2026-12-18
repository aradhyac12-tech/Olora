-- 0023_notification_prefs.sql — one honest setting for the in-app Updates list. Requests that need a person's answer are never hideable. Depends on 0002.
BEGIN;
CREATE TABLE notification_prefs (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  progress_updates boolean NOT NULL DEFAULT true,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- More optional, self-declared discovery details (Slice 5.5 follow-up). Each is hidden until its owner shows it.
ALTER TABLE profile_discovery
  ADD COLUMN industry   text CHECK (industry IS NULL OR length(industry) BETWEEN 1 AND 80),
  ADD COLUMN education  text CHECK (education IS NULL OR length(education) BETWEEN 1 AND 200),
  ADD COLUMN experience text CHECK (experience IS NULL OR length(experience) BETWEEN 1 AND 300),
  ADD COLUMN show_background boolean NOT NULL DEFAULT false;
COMMIT;
