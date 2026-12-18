-- Seats schema. Idempotent: safe to run on every start.
-- All timestamps are INTEGER milliseconds since epoch (UTC).
-- Bump user_version (last line) when the schema changes; scripts/init-db.mjs
-- recreates an older local DB instead of running on a stale schema.

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  title       TEXT    NOT NULL CHECK (length(trim(title)) > 0),
  starts_at   INTEGER NOT NULL,
  capacity    INTEGER NOT NULL CHECK (capacity >= 1),
  created_at  INTEGER NOT NULL
);

-- Status lifecycle:
--   held -> confirmed        (mock checkout done)
--   held -> expired          (hold ran out; seat passes to the waitlist)
--   waitlisted -> held       (promoted when a seat frees up)
--   held/confirmed/waitlisted -> cancelled
-- A seat is taken by 'held' and 'confirmed' rows. Seats are numbered 1..capacity
-- (shown as A1, A2, ... in rows of 10); waitlisted rows have no seat.
CREATE TABLE IF NOT EXISTS registrations (
  id              INTEGER PRIMARY KEY,
  event_id        INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name            TEXT    NOT NULL CHECK (length(trim(name)) > 0),
  email           TEXT    NOT NULL,            -- trimmed, as entered (shown to organizer)
  email_norm      TEXT    NOT NULL,            -- trimmed + lowercased (used for uniqueness)
  status          TEXT    NOT NULL CHECK (status IN ('held', 'confirmed', 'waitlisted', 'cancelled', 'expired')),
  seat            INTEGER CHECK (seat IS NULL OR seat >= 1), -- kept on cancelled/expired rows as history
  token_hash      TEXT    NOT NULL UNIQUE,     -- sha256 of the private link token; raw token never stored
  created_at      INTEGER NOT NULL,            -- signup time; waitlist order = (created_at, id)
  promoted_at     INTEGER,                     -- set when moved waitlisted -> held
  hold_expires_at INTEGER,                     -- set while status = 'held'
  payment_method  TEXT CHECK (payment_method IS NULL OR payment_method IN ('venue', 'bank_transfer', 'card')),
  confirmed_at    INTEGER,                     -- mock checkout time
  expired_at      INTEGER,
  cancelled_at    INTEGER,
  CHECK (status <> 'held' OR hold_expires_at IS NOT NULL),
  CHECK (status NOT IN ('held', 'confirmed') OR seat IS NOT NULL)
);

-- One active signup per email per event. Enforced by the DB as a backstop;
-- lib/booking.ts checks first so it can return a friendly message.
CREATE UNIQUE INDEX IF NOT EXISTS registrations_one_active_per_email
  ON registrations (event_id, email_norm)
  WHERE status IN ('held', 'confirmed', 'waitlisted');

-- One person per seat: the database itself refuses a second hold on a taken seat,
-- even if two requests race for it.
CREATE UNIQUE INDEX IF NOT EXISTS registrations_one_person_per_seat
  ON registrations (event_id, seat)
  WHERE status IN ('held', 'confirmed');

-- Counting seats and reading the waitlist in FIFO order.
CREATE INDEX IF NOT EXISTS registrations_event_status_order
  ON registrations (event_id, status, created_at, id);

-- Finding expired holds quickly.
CREATE INDEX IF NOT EXISTS registrations_held_expiry
  ON registrations (status, hold_expires_at);

PRAGMA user_version = 3;
