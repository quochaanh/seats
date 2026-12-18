// All booking rules live here: validation, signup, waitlist, cancel + promotion.
// No UI code. Every function takes the DB handle as its first argument so tests
// can pass a fresh temp database, and an optional `now` (ms) so time is testable.
//
// Concurrency model: SQLite allows one writer at a time. Each write operation
// runs inside `db.transaction(fn).immediate()`, i.e. BEGIN IMMEDIATE, which takes
// the write lock *before* reading the seat count. A second writer waits (busy_timeout)
// until the first commits, then reads the updated count. So "check seats left"
// and "insert confirmed row" can never interleave across connections.
//
// Note: only erasable TypeScript syntax is used (no enums/namespaces), and the
// only import from ./db is type-only, so the concurrency test can load this file
// directly in worker threads with Node's built-in type stripping.

import { createHash, randomBytes } from "node:crypto";
import type { DB } from "./db";

// ---------- Types ----------

export type RegistrationStatus = "confirmed" | "waitlisted" | "cancelled";

export type ErrorCode =
  | "invalid_input"
  | "not_found"
  | "event_past"
  | "duplicate"
  | "invalid_token"
  | "already_cancelled";

export type Failure = {
  ok: false;
  error: ErrorCode;
  message: string;
  fieldErrors?: Record<string, string>;
};

export type EventRow = {
  id: number;
  title: string;
  starts_at: number;
  capacity: number;
  created_at: number;
};

export type EventSummary = EventRow & {
  confirmed_count: number;
  waitlist_count: number;
  seats_left: number;
  is_full: boolean;
};

export type PublicAttendee = { id: number; name: string };
export type PublicWaitlistEntry = PublicAttendee & { position: number };

export type OrganizerAttendee = {
  id: number;
  name: string;
  email: string;
  created_at: number;
  promoted_at: number | null;
};
export type OrganizerWaitlistEntry = OrganizerAttendee & { position: number };

type RegistrationRow = {
  id: number;
  event_id: number;
  name: string;
  email: string;
  email_norm: string;
  status: RegistrationStatus;
  token_hash: string;
  created_at: number;
  promoted_at: number | null;
  cancelled_at: number | null;
};

// ---------- Limits & validation helpers ----------

export const LIMITS = {
  titleMax: 200,
  nameMax: 100,
  emailMax: 254,
  capacityMax: 10_000,
} as const;

// Deliberately simple: something@something.tld, no spaces. Real verification would
// need a confirmation email, which is out of scope.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(error: ErrorCode, message: string, fieldErrors?: Record<string, string>): Failure {
  return fieldErrors ? { ok: false, error, message, fieldErrors } : { ok: false, error, message };
}

function asTrimmedString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Accepts epoch ms, a Date, or an ISO-8601 string (with offset/Z). Returns ms or null. */
function parseTime(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === "string" && v.trim() !== "") {
    const t = Date.parse(v.trim());
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function parseCapacity(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) return Number(v);
  return null;
}

// ---------- Internal queries (must be called inside a transaction for writes) ----------

function getEventRow(db: DB, eventId: number): EventRow | undefined {
  return db.prepare("SELECT * FROM events WHERE id = ?").get(eventId) as EventRow | undefined;
}

function countByStatus(db: DB, eventId: number, status: RegistrationStatus): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = ?")
    .get(eventId, status) as { n: number };
  return row.n;
}

/** 1-based waitlist position, computed from FIFO order (created_at, id). Never stored. */
function waitlistPosition(db: DB, reg: Pick<RegistrationRow, "event_id" | "created_at" | "id">): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM registrations
       WHERE event_id = ? AND status = 'waitlisted'
         AND (created_at < ? OR (created_at = ? AND id < ?))`
    )
    .get(reg.event_id, reg.created_at, reg.created_at, reg.id) as { n: number };
  return row.n + 1;
}

/**
 * Move people from the waitlist to confirmed, oldest first, while seats are free.
 * Normally promotes at most one person (after one cancellation). Written as a loop
 * so it stays correct for any future path that frees several seats at once.
 */
function fillFreeSeats(db: DB, event: EventRow, now: number): PublicAttendee[] {
  const promoted: PublicAttendee[] = [];
  let free = event.capacity - countByStatus(db, event.id, "confirmed");
  const next = db.prepare(
    `SELECT id, name FROM registrations
     WHERE event_id = ? AND status = 'waitlisted'
     ORDER BY created_at, id LIMIT 1`
  );
  const promote = db.prepare(
    "UPDATE registrations SET status = 'confirmed', promoted_at = ? WHERE id = ? AND status = 'waitlisted'"
  );
  while (free > 0) {
    const first = next.get(event.id) as PublicAttendee | undefined;
    if (!first) break;
    promote.run(now, first.id);
    promoted.push(first);
    free--;
  }
  return promoted;
}

// ---------- Events ----------

export type CreateEventInput = { title: unknown; startsAt: unknown; capacity: unknown };

export function createEvent(
  db: DB,
  input: CreateEventInput,
  now: number = Date.now()
): { ok: true; event: EventRow } | Failure {
  const fieldErrors: Record<string, string> = {};

  const title = asTrimmedString(input.title);
  if (!title) fieldErrors.title = "Title is required.";
  else if (title.length > LIMITS.titleMax) fieldErrors.title = `Title must be at most ${LIMITS.titleMax} characters.`;

  const startsAt = parseTime(input.startsAt);
  if (startsAt === null) fieldErrors.startsAt = "A valid date and time is required.";
  else if (startsAt <= now) fieldErrors.startsAt = "The event must be in the future.";

  const capacity = parseCapacity(input.capacity);
  if (capacity === null || capacity < 1) fieldErrors.capacity = "Capacity must be a whole number of at least 1.";
  else if (capacity > LIMITS.capacityMax) fieldErrors.capacity = `Capacity must be at most ${LIMITS.capacityMax}.`;

  if (Object.keys(fieldErrors).length > 0) {
    return fail("invalid_input", "Please fix the highlighted fields.", fieldErrors);
  }

  const info = db
    .prepare("INSERT INTO events (title, starts_at, capacity, created_at) VALUES (?, ?, ?, ?)")
    .run(title, startsAt, capacity, now);
  return { ok: true, event: getEventRow(db, Number(info.lastInsertRowid))! };
}

const SUMMARY_SELECT = `
  SELECT e.*,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed_count,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlist_count
  FROM events e`;

function toSummary(row: EventRow & { confirmed_count: number; waitlist_count: number }): EventSummary {
  const seats_left = Math.max(0, row.capacity - row.confirmed_count);
  return { ...row, seats_left, is_full: seats_left === 0 };
}

/** Events with counts, soonest first. `upcomingOnly` hides events that already started. */
export function listEvents(
  db: DB,
  opts: { upcomingOnly?: boolean; now?: number } = {}
): EventSummary[] {
  const now = opts.now ?? Date.now();
  const rows = opts.upcomingOnly
    ? db.prepare(`${SUMMARY_SELECT} WHERE e.starts_at > ? ORDER BY e.starts_at, e.id`).all(now)
    : db.prepare(`${SUMMARY_SELECT} ORDER BY e.starts_at, e.id`).all();
  return (rows as Array<EventRow & { confirmed_count: number; waitlist_count: number }>).map(toSummary);
}

function getSummary(db: DB, eventId: number): EventSummary | null {
  const row = db.prepare(`${SUMMARY_SELECT} WHERE e.id = ?`).get(eventId) as
    | (EventRow & { confirmed_count: number; waitlist_count: number })
    | undefined;
  return row ? toSummary(row) : null;
}

/** Public event page data: names only, never emails. */
export function getEventPublic(
  db: DB,
  eventId: number
): { event: EventSummary; confirmed: PublicAttendee[]; waitlist: PublicWaitlistEntry[] } | null {
  // One read transaction so counts and lists come from the same snapshot.
  return db.transaction(() => {
    const event = getSummary(db, eventId);
    if (!event) return null;
    const confirmed = db
      .prepare(
        `SELECT id, name FROM registrations
         WHERE event_id = ? AND status = 'confirmed' ORDER BY created_at, id`
      )
      .all(eventId) as PublicAttendee[];
    const waitlist = (
      db
        .prepare(
          `SELECT id, name FROM registrations
           WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at, id`
        )
        .all(eventId) as PublicAttendee[]
    ).map((r, i) => ({ ...r, position: i + 1 }));
    return { event, confirmed, waitlist };
  })();
}

/** Organizer view: includes emails and signup times. No auth in this demo (documented gap). */
export function getEventOrganizer(
  db: DB,
  eventId: number
): { event: EventSummary; confirmed: OrganizerAttendee[]; waitlist: OrganizerWaitlistEntry[] } | null {
  return db.transaction(() => {
    const event = getSummary(db, eventId);
    if (!event) return null;
    const cols = "id, name, email, created_at, promoted_at";
    const confirmed = db
      .prepare(
        `SELECT ${cols} FROM registrations
         WHERE event_id = ? AND status = 'confirmed' ORDER BY created_at, id`
      )
      .all(eventId) as OrganizerAttendee[];
    const waitlist = (
      db
        .prepare(
          `SELECT ${cols} FROM registrations
           WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at, id`
        )
        .all(eventId) as OrganizerAttendee[]
    ).map((r, i) => ({ ...r, position: i + 1 }));
    return { event, confirmed, waitlist };
  })();
}

// ---------- Signup ----------

export type SignupInput = { name: unknown; email: unknown };

export type SignupSuccess =
  | { ok: true; status: "confirmed"; registrationId: number; token: string }
  | { ok: true; status: "waitlisted"; position: number; registrationId: number; token: string };

/**
 * Sign up for an event. Inside one BEGIN IMMEDIATE transaction:
 * check event exists & is upcoming, check duplicate email, count confirmed seats,
 * insert as confirmed (room left) or waitlisted (full).
 * Returns the raw token exactly once; only its hash is stored.
 */
export function signup(
  db: DB,
  eventId: number,
  input: SignupInput,
  now: number = Date.now()
): SignupSuccess | Failure {
  const fieldErrors: Record<string, string> = {};
  const name = asTrimmedString(input.name);
  if (!name) fieldErrors.name = "Name is required.";
  else if (name.length > LIMITS.nameMax) fieldErrors.name = `Name must be at most ${LIMITS.nameMax} characters.`;

  const email = asTrimmedString(input.email);
  if (!email || email.length > LIMITS.emailMax || !EMAIL_RE.test(email)) {
    fieldErrors.email = "A valid email address is required.";
  }
  if (Object.keys(fieldErrors).length > 0) {
    return fail("invalid_input", "Please fix the highlighted fields.", fieldErrors);
  }

  const emailNorm = normalizeEmail(email);
  const token = newToken();
  const tokenHash = hashToken(token);

  const run = db.transaction((): SignupSuccess | Failure => {
    const event = getEventRow(db, eventId);
    if (!event) return fail("not_found", "This event does not exist.");
    if (event.starts_at <= now) return fail("event_past", "This event has already started, so signups are closed.");

    const existing = db
      .prepare(
        "SELECT id FROM registrations WHERE event_id = ? AND email_norm = ? AND status <> 'cancelled'"
      )
      .get(eventId, emailNorm);
    if (existing) {
      return fail(
        "duplicate",
        "This email is already signed up for this event. Use the private link you received to see your status."
      );
    }

    const confirmed = countByStatus(db, eventId, "confirmed");
    const status: RegistrationStatus = confirmed < event.capacity ? "confirmed" : "waitlisted";

    const info = db
      .prepare(
        `INSERT INTO registrations (event_id, name, email, email_norm, status, token_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(eventId, name, email, emailNorm, status, tokenHash, now);
    const registrationId = Number(info.lastInsertRowid);

    if (status === "confirmed") return { ok: true, status, registrationId, token };
    const position = waitlistPosition(db, { event_id: eventId, created_at: now, id: registrationId });
    return { ok: true, status, position, registrationId, token };
  });

  try {
    return run.immediate();
  } catch (err) {
    // Backstop: the partial unique index rejected a duplicate we somehow missed.
    if (err instanceof Error && "code" in err && (err as { code: string }).code === "SQLITE_CONSTRAINT_UNIQUE") {
      return fail("duplicate", "This email is already signed up for this event.");
    }
    throw err;
  }
}

// ---------- Personal status (by token) ----------

export type RegistrationView = {
  registration: {
    id: number;
    name: string;
    email: string; // shown only to the token holder (it is their own email)
    status: RegistrationStatus;
    created_at: number;
    promoted_at: number | null;
    cancelled_at: number | null;
  };
  position: number | null; // waitlist position, only when waitlisted
  event: EventSummary;
};

export function getRegistrationByToken(db: DB, token: string): RegistrationView | null {
  if (typeof token !== "string" || token === "") return null;
  return db.transaction((): RegistrationView | null => {
    const reg = db.prepare("SELECT * FROM registrations WHERE token_hash = ?").get(hashToken(token)) as
      | RegistrationRow
      | undefined;
    if (!reg) return null;
    const event = getSummary(db, reg.event_id)!;
    return {
      registration: {
        id: reg.id,
        name: reg.name,
        email: reg.email,
        status: reg.status,
        created_at: reg.created_at,
        promoted_at: reg.promoted_at,
        cancelled_at: reg.cancelled_at,
      },
      position: reg.status === "waitlisted" ? waitlistPosition(db, reg) : null,
      event,
    };
  })();
}

// ---------- Cancel (+ promote) ----------

export type CancelSuccess = {
  ok: true;
  wasStatus: "confirmed" | "waitlisted";
  promoted: PublicAttendee[]; // who got the freed seat, if anyone
};

/**
 * Cancel the registration that owns this token. In the SAME BEGIN IMMEDIATE
 * transaction, if a confirmed seat was freed, promote the first waitlisted person.
 * Either both happen or neither does.
 */
export function cancel(db: DB, token: string, now: number = Date.now()): CancelSuccess | Failure {
  if (typeof token !== "string" || token === "") return fail("invalid_token", "This link is not valid.");
  const tokenHash = hashToken(token);

  return db
    .transaction((): CancelSuccess | Failure => {
      const reg = db.prepare("SELECT * FROM registrations WHERE token_hash = ?").get(tokenHash) as
        | RegistrationRow
        | undefined;
      if (!reg) return fail("invalid_token", "This link is not valid.");
      if (reg.status === "cancelled") return fail("already_cancelled", "This signup was already cancelled.");

      const event = getEventRow(db, reg.event_id)!;
      if (event.starts_at <= now) {
        return fail("event_past", "This event has already started, so it can no longer be cancelled here.");
      }

      db.prepare("UPDATE registrations SET status = 'cancelled', cancelled_at = ? WHERE id = ?").run(now, reg.id);

      const promoted = reg.status === "confirmed" ? fillFreeSeats(db, event, now) : [];
      return { ok: true, wasStatus: reg.status, promoted };
    })
    .immediate();
}
