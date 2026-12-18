-- 0017_admin_contacts.sql — an optional contact number, visible only to its owner and Olora's administrators. Depends on 0015.
BEGIN;

CREATE TABLE user_contacts (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone      text NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{6,14}$'), -- E.164, typed by the member; not verified
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
