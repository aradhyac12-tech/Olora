-- 0035_recommendation_feedback.sql — private, reversible feedback on suggestions. Depends on 0029.
-- Nothing here is ever shown to, or sent to, the person the feedback is about. Every effect expires (see the service), so one accidental tap never hides someone for good.
BEGIN;
CREATE TABLE recommendation_feedback (
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  other_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('relevant','not_relevant','know_them','not_interested','hide')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, other_user_id), CHECK (user_id <> other_user_id)
);
-- "Show fewer suggestions of this kind": the reason kinds the person wants less of.
CREATE TABLE recommendation_preferences (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  fewer      text[] NOT NULL DEFAULT '{}' CHECK (cardinality(fewer) <= 8 AND fewer <@ ARRAY['interest','skill','help','headline','background','path','community']),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
