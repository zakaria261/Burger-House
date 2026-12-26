-- Temperature readings are stored as individual records, like stock and shifts.
ALTER TABLE app_records DROP CONSTRAINT IF EXISTS app_records_kind_check;
ALTER TABLE app_records ADD CONSTRAINT app_records_kind_check
  CHECK (kind IN ('entries', 'employees', 'shifts', 'notes', 'audit', 'stock', 'stockMoves', 'temperatures'));

-- Photos are kept out of the shared state: product pictures, and clock-in pictures that only the
-- manager can open and that are deleted after 30 days.
CREATE TABLE photos (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('clock', 'stock')),
  mime text NOT NULL CHECK (mime = 'image/jpeg'),
  bytes bytea NOT NULL CHECK (octet_length(bytes) <= 600000),
  employee_id text,
  item_id text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX photos_clock_created ON photos(created_at) WHERE kind = 'clock';

-- A tablet is trusted once it has signed in with the staff mailbox: no pairing code, no browser key.
ALTER TABLE terminals ALTER COLUMN public_key DROP NOT NULL;
ALTER TABLE terminals ALTER COLUMN key_thumbprint DROP NOT NULL;
ALTER TABLE staff_sessions ADD COLUMN photo_required boolean NOT NULL DEFAULT false;

-- The former rules locked the tablet too easily: start again from a clean state.
DELETE FROM pin_guard;
