-- Seats schema. Idempotent: safe to run on every start.
-- All timestamps are INTEGER milliseconds since epoch (UTC).

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  title       TEXT    NOT NULL CHECK (length(trim(title)) > 0),
  starts_at   INTEGER NOT NULL,
  capacity    INTEGER NOT NULL CHECK (capacity >= 1),
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS registrations (
  id            INTEGER PRIMARY KEY,
  event_id      INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name          TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  email         TEXT    NOT NULL,            -- trimmed, as entered (shown to organizer)
  email_norm    TEXT    NOT NULL,            -- trimmed + lowercased (used for uniqueness)
  status        TEXT    NOT NULL CHECK (status IN ('confirmed', 'waitlisted', 'cancelled')),
  token_hash    TEXT    NOT NULL UNIQUE,     -- sha256 of the private link token; raw token never stored
  created_at    INTEGER NOT NULL,            -- signup time; waitlist order = (created_at, id)
  promoted_at   INTEGER,                     -- set when moved waitlisted -> confirmed
  cancelled_at  INTEGER
);

-- One active (non-cancelled) signup per email per event. Enforced by the DB as a
-- backstop; lib/booking.ts checks first so it can return a friendly message.
CREATE UNIQUE INDEX IF NOT EXISTS registrations_one_active_per_email
  ON registrations (event_id, email_norm)
  WHERE status <> 'cancelled';

-- Counting confirmed seats and reading the waitlist in FIFO order.
CREATE INDEX IF NOT EXISTS registrations_event_status_order
  ON registrations (event_id, status, created_at, id);
