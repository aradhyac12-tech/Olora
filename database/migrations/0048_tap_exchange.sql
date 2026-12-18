-- OLOra Tap: a short-lived, single-use, explicitly started in-person exchange between two members.
-- The token (QR or NFC) is only a lookup key to this row: random, hashed at rest, expires in minutes, redeemed once. It carries no profile data.
CREATE TABLE tap_exchanges (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  guest_id           uuid REFERENCES users(id) ON DELETE CASCADE,
  token_hash         text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status             text NOT NULL DEFAULT 'waiting_for_peer'
                       CHECK (status IN ('waiting_for_peer','exchanged','confirmed','completed','expired','cancelled','rejected')),
  via                text NOT NULL DEFAULT 'qr' CHECK (via IN ('qr','nfc')),
  expires_at         timestamptz NOT NULL,
  host_confirmed_at  timestamptz,
  guest_confirmed_at timestamptz,
  relationship_id    uuid REFERENCES relationships(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tap_two_people CHECK (guest_id IS NULL OR guest_id <> host_id),
  CONSTRAINT tap_guest_once_exchanged CHECK ((status = 'waiting_for_peer') = (guest_id IS NULL) OR status IN ('expired','cancelled','rejected'))
);
-- One open exchange per person who is showing a code.
CREATE UNIQUE INDEX tap_one_open_per_host ON tap_exchanges (host_id) WHERE status IN ('waiting_for_peer','exchanged','confirmed');
CREATE INDEX tap_guest ON tap_exchanges (guest_id) WHERE guest_id IS NOT NULL;
CREATE INDEX tap_created ON tap_exchanges (created_at);
