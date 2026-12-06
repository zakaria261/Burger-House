-- Staff clock-in space: roles, trusted terminals, short personal sessions and an audit journal.
-- Additive only: existing device sessions keep working as manager sessions.
ALTER TABLE device_sessions ADD COLUMN role text NOT NULL DEFAULT 'admin';
ALTER TABLE device_sessions ADD CONSTRAINT device_sessions_role_check CHECK (role IN ('admin', 'staff'));

-- A terminal is a staff device session approved by the manager. Its requests are signed with a
-- non-extractable P-256 key kept by the browser; only the public key is stored here.
CREATE TABLE terminals (
  id uuid PRIMARY KEY,
  device_id uuid NOT NULL REFERENCES device_sessions(id),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 40),
  public_key jsonb NOT NULL,
  key_thumbprint text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
  pairing_code_hash text,
  pairing_expires_at timestamptz,
  pairing_failures integer NOT NULL DEFAULT 0,
  requested_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  approved_by text,
  expires_at timestamptz,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_by text,
  revoke_reason text
);
CREATE UNIQUE INDEX terminals_one_live_per_device ON terminals(device_id) WHERE status <> 'revoked';
CREATE INDEX terminals_requested ON terminals(requested_at DESC);

-- Individual session opened by a valid personal code, closed by the clock action itself.
CREATE TABLE staff_sessions (
  id uuid PRIMARY KEY,
  secret_hash text NOT NULL,
  terminal_id uuid NOT NULL REFERENCES terminals(id),
  employee_id text NOT NULL,
  pin_set_at text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz
);
CREATE INDEX staff_sessions_open ON staff_sessions(terminal_id) WHERE closed_at IS NULL;
CREATE INDEX staff_sessions_employee ON staff_sessions(employee_id) WHERE closed_at IS NULL;

-- Each signed request id is accepted once per terminal; clock responses are kept for idempotent retries.
CREATE TABLE terminal_requests (
  terminal_id uuid NOT NULL REFERENCES terminals(id),
  request_id text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (terminal_id, request_id)
);
CREATE INDEX terminal_requests_created ON terminal_requests(created_at);

-- Failed code attempts per terminal and for the whole restaurant, with a progressive lock.
CREATE TABLE pin_guard (
  key text PRIMARY KEY,
  failures integer NOT NULL,
  window_started_at timestamptz NOT NULL,
  locked_until timestamptz
);

-- Append-only journal of clock attempts. Codes are never written here.
CREATE TABLE clock_journal (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL,
  source text NOT NULL,
  event text,
  employee_id text,
  terminal_id uuid,
  device_id uuid,
  request_id text,
  actor text,
  detail text
);
CREATE INDEX clock_journal_at ON clock_journal(at DESC);
