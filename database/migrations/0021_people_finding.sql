-- 0021_people_finding.sql — two opt-in ways to be found: by someone's address book (matched on confirmed email only) and by being nearby. Depends on 0011.
-- Both are OFF until the person turns them on. Nothing here creates a connection.
BEGIN;
CREATE TABLE people_finding (
  user_id     uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  by_contacts boolean NOT NULL DEFAULT false,
  nearby      boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Only a coarse grid cell (about 1 km) is ever stored, never the position itself, and a row disappears when it expires.
CREATE TABLE nearby_presence (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cell_lat   integer NOT NULL CHECK (cell_lat BETWEEN -9000 AND 9000),
  cell_lon   integer NOT NULL CHECK (cell_lon BETWEEN -18000 AND 18000),
  seen_at    timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT nearby_short_lived CHECK (expires_at > seen_at AND expires_at <= seen_at + interval '1 hour')
);
CREATE INDEX nearby_presence_cell_idx ON nearby_presence (cell_lat, cell_lon, expires_at);
COMMIT;
