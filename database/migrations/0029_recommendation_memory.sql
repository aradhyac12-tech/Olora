-- Discovery memory, private to each person: who was suggested (so suggestions rotate instead of repeating) and who they said "not for me" to.
-- Neither table is ever shown to the other person. A dismissal can be undone by deleting the row (it also expires by itself after 90 days in the query).
CREATE TABLE recommendation_exposure (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shown_count   integer NOT NULL DEFAULT 1 CHECK (shown_count > 0),
  first_shown_at timestamptz NOT NULL DEFAULT now(),
  last_shown_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, other_user_id), CHECK (user_id <> other_user_id)
);
CREATE INDEX recommendation_exposure_recent_idx ON recommendation_exposure (user_id, last_shown_at);
CREATE TABLE recommendation_dismissals (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, other_user_id), CHECK (user_id <> other_user_id)
);
