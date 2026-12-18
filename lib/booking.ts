// All booking rules live here: validation, signup, seat holds, mock checkout,
// waitlist, cancel + promotion. No UI code. Every function takes the DB handle as
// its first argument so tests can pass a fresh temp database, and an optional
// `now` (ms) so time is testable.
//
// Seats are numbered 1..capacity (the UI shows them as A1, A2, ... in rows of 10).
// Like booking a cinema seat, a person picks one free seat.
//
// Seat lifecycle:
//   signup with room  -> picks a free seat -> held (expires after HOLD) -> confirmed (mock checkout)
//   signup when full  -> waitlisted (no seat) -> held on a freed seat (promoted, FIFO) -> confirmed
//   held past expiry  -> expired; the seat goes to the next waitlisted person,
//                        or becomes free for anyone to pick if nobody is waiting
//   any active state  -> cancelled (a freed seat goes to the next waitlisted person)
// A seat is "taken" by rows in status 'held' or 'confirmed'.
//
// Concurrency model: SQLite allows one writer at a time. Every write runs inside
// `db.transaction(fn).immediate()`, i.e. BEGIN IMMEDIATE, which takes the write lock
// *before* reading the seat count. A second writer waits (busy_timeout) until the
// first commits, then reads the updated count. So "check seats left" and "take a
// seat" can never interleave across connections.
//
// Hold expiry: every read or write of an event first releases its expired holds and
// promotes from the waitlist, in a write transaction (reads that find nothing expired
// stay read-only). That lazy step is what guarantees correctness. On top of it,
// lib/live.ts runs an in-process timer that calls releaseExpiredHolds() right when
// the next hold expires, so promotion happens on time even if nobody is reading.
//
// Change notifications: after a write commits, listeners registered with
// onBookingChange() get the affected event id (lib/live.ts pushes it to browsers
// over Server-Sent Events). Nothing is announced for a rolled-back transaction.
//
// Note: only erasable TypeScript syntax is used (no enums/namespaces), and the
// only import from ./db is type-only, so the concurrency test can load this file
// directly in worker threads with Node's built-in type stripping.

import { createHash, randomBytes } from "node:crypto";
import type { DB } from "./db";

// ---------- Types ----------

export type RegistrationStatus = "held" | "confirmed" | "waitlisted" | "cancelled" | "expired";

export const PAYMENT_METHODS = {
  venue: "Pay at the venue",
  bank_transfer: "Bank transfer",
  card: "Card",
} as const;
export type PaymentMethod = keyof typeof PAYMENT_METHODS;

export function isPaymentMethod(v: unknown): v is PaymentMethod {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(PAYMENT_METHODS, v);
}

export type ErrorCode =
  | "invalid_input"
  | "not_found"
  | "event_past"
  | "duplicate"
  | "invalid_token"
  | "already_cancelled"
  | "hold_expired"
  | "not_held"
  | "seat_taken";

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
  confirmed_count: number; // checkout done
  held_count: number; // seat held, checkout pending
  taken_count: number; // confirmed + held: seats that are not available
  waitlist_count: number;
  seats_left: number;
  is_full: boolean;
};

export type PublicAttendee = { id: number; name: string; status: "held" | "confirmed"; seat: number };
/** A seat that is not free. Carries no personal data: safe for the public seat map. */
export type OccupiedSeat = { seat: number; state: "held" | "confirmed" };
export type PublicWaitlistEntry = { id: number; name: string; position: number };

export type OrganizerAttendee = {
  id: number;
  name: string;
  email: string;
  status: RegistrationStatus;
  seat: number | null;
  created_at: number;
  promoted_at: number | null;
  hold_expires_at: number | null;
  payment_method: PaymentMethod | null;
  confirmed_at: number | null;
};
export type OrganizerWaitlistEntry = OrganizerAttendee & { position: number };

type RegistrationRow = {
  id: number;
  event_id: number;
  name: string;
  email: string;
  email_norm: string;
  status: RegistrationStatus;
  seat: number | null;
  token_hash: string;
  created_at: number;
  promoted_at: number | null;
  hold_expires_at: number | null;
  payment_method: PaymentMethod | null;
  confirmed_at: number | null;
  expired_at: number | null;
  cancelled_at: number | null;
};

// ---------- Config, limits & validation helpers ----------

export const DEFAULT_HOLD_SECONDS = 300;

/** How long a seat is held for checkout. Override with SEATS_HOLD_SECONDS (e.g. 30 for a demo). */
export function holdDurationMs(): number {
  const raw = Number(process.env.SEATS_HOLD_SECONDS);
  return (Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HOLD_SECONDS) * 1000;
}

export const LIMITS = {
  titleMax: 200,
  nameMax: 100,
  emailMax: 254,
  capacityMax: 500, // every seat is drawn on the seat map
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

// ---------- Change notifications ----------

type ChangeListener = (eventId: number) => void;
const listeners = new Set<ChangeListener>();
// Event ids changed by the current write transaction; announced only after commit.
const pendingChanges = new Set<number>();

/** Subscribe to "event X changed" after each committed write. Returns an unsubscribe function. */
export function onBookingChange(listener: ChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function markChanged(eventId: number): void {
  pendingChanges.add(eventId);
}

function flushChanges(): void {
  const ids = [...pendingChanges];
  pendingChanges.clear();
  for (const id of ids) {
    for (const listener of listeners) {
      try {
        listener(id);
      } catch {
        // A broken listener must never break booking.
      }
    }
  }
}

/** Run `fn` in BEGIN IMMEDIATE; announce changes only if it commits. */
function writeTx<T>(db: DB, fn: () => T): T {
  pendingChanges.clear();
  try {
    const result = db.transaction(fn).immediate();
    flushChanges();
    return result;
  } catch (err) {
    pendingChanges.clear(); // rolled back: nothing changed
    throw err;
  }
}

// ---------- Internal queries (writes must run inside a transaction) ----------

function getEventRow(db: DB, eventId: number): EventRow | undefined {
  return db.prepare("SELECT * FROM events WHERE id = ?").get(eventId) as EventRow | undefined;
}

function getRegByHash(db: DB, tokenHash: string): RegistrationRow | undefined {
  return db.prepare("SELECT * FROM registrations WHERE token_hash = ?").get(tokenHash) as
    | RegistrationRow
    | undefined;
}

function occupiedSeats(db: DB, eventId: number): OccupiedSeat[] {
  return (
    db
      .prepare("SELECT seat, status FROM registrations WHERE event_id = ? AND status IN ('held', 'confirmed') ORDER BY seat")
      .all(eventId) as { seat: number; status: "held" | "confirmed" }[]
  ).map((r) => ({ seat: r.seat, state: r.status }));
}

function seatsTaken(db: DB, eventId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status IN ('held', 'confirmed')")
    .get(eventId) as { n: number };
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

/** Seat numbers that nobody holds or owns, lowest first. */
function freeSeats(db: DB, event: EventRow): number[] {
  const taken = new Set(
    (
      db
        .prepare("SELECT seat FROM registrations WHERE event_id = ? AND status IN ('held', 'confirmed')")
        .all(event.id) as { seat: number }[]
    ).map((r) => r.seat)
  );
  const free: number[] = [];
  for (let seat = 1; seat <= event.capacity; seat++) if (!taken.has(seat)) free.push(seat);
  return free;
}

/**
 * Give free seats to the waitlist, oldest first. Each promoted person gets a fresh
 * hold on a specific seat (the one just freed, since seats are only free here when
 * one was released). Normally promotes at most one person; written as a loop so it
 * stays correct when several seats free up at once (e.g. several holds expired together).
 * If nobody is waiting, the seat simply stays free for anyone to pick.
 */
function fillFreeSeats(db: DB, event: EventRow, now: number): { id: number; name: string; seat: number }[] {
  const promoted: { id: number; name: string; seat: number }[] = [];
  if (event.starts_at <= now) return promoted; // no point promoting into a started event
  const free = freeSeats(db, event);
  const next = db.prepare(
    `SELECT id, name FROM registrations
     WHERE event_id = ? AND status = 'waitlisted'
     ORDER BY created_at, id LIMIT 1`
  );
  const promote = db.prepare(
    `UPDATE registrations SET status = 'held', seat = ?, promoted_at = ?, hold_expires_at = ?
     WHERE id = ? AND status = 'waitlisted'`
  );
  for (const seat of free) {
    const first = next.get(event.id) as { id: number; name: string } | undefined;
    if (!first) break;
    promote.run(seat, now, now + holdDurationMs(), first.id);
    markChanged(event.id);
    promoted.push({ ...first, seat });
  }
  return promoted;
}

/**
 * Expire holds whose time is up and pass the seats on to the waitlist (FIFO).
 * Must run inside a write transaction. `eventId` limits the work to one event.
 */
function expireHoldsInTx(db: DB, now: number, eventId?: number): void {
  const events = (
    eventId === undefined
      ? db
          .prepare("SELECT DISTINCT event_id FROM registrations WHERE status = 'held' AND hold_expires_at <= ?")
          .all(now)
      : db
          .prepare(
            `SELECT DISTINCT event_id FROM registrations
             WHERE status = 'held' AND hold_expires_at <= ? AND event_id = ?`
          )
          .all(now, eventId)
  ) as { event_id: number }[];

  const expire = db.prepare(
    `UPDATE registrations SET status = 'expired', expired_at = ?
     WHERE event_id = ? AND status = 'held' AND hold_expires_at <= ?`
  );
  for (const { event_id } of events) {
    expire.run(now, event_id, now);
    markChanged(event_id);
    fillFreeSeats(db, getEventRow(db, event_id)!, now);
  }
}

/**
 * Release expired holds (all events, or one). Called by every read path and by the
 * expiry timer in lib/live.ts. If nothing has expired (the usual case) it only reads;
 * otherwise it runs one short BEGIN IMMEDIATE transaction.
 */
export function releaseExpiredHolds(db: DB, now: number = Date.now(), eventId?: number): void {
  const due =
    eventId === undefined
      ? db.prepare("SELECT 1 FROM registrations WHERE status = 'held' AND hold_expires_at <= ? LIMIT 1").get(now)
      : db
          .prepare(
            "SELECT 1 FROM registrations WHERE event_id = ? AND status = 'held' AND hold_expires_at <= ? LIMIT 1"
          )
          .get(eventId, now);
  if (due) writeTx(db, () => expireHoldsInTx(db, now, eventId));
}

/** Earliest hold expiry still pending (any event), or null. Used to schedule the expiry timer. */
export function nextHoldExpiry(db: DB): number | null {
  const row = db.prepare("SELECT MIN(hold_expires_at) AS t FROM registrations WHERE status = 'held'").get() as {
    t: number | null;
  };
  return row.t;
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
  const event = getEventRow(db, Number(info.lastInsertRowid))!;
  markChanged(event.id);
  flushChanges();
  return { ok: true, event };
}

const SUMMARY_SELECT = `
  SELECT e.*,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'confirmed') AS confirmed_count,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'held') AS held_count,
    (SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id AND r.status = 'waitlisted') AS waitlist_count
  FROM events e`;

type SummaryRow = EventRow & { confirmed_count: number; held_count: number; waitlist_count: number };

function toSummary(row: SummaryRow): EventSummary {
  const taken_count = row.confirmed_count + row.held_count;
  const seats_left = Math.max(0, row.capacity - taken_count);
  return { ...row, taken_count, seats_left, is_full: seats_left === 0 };
}

/** Events with counts, soonest first. `upcomingOnly` hides events that already started. */
export function listEvents(db: DB, opts: { upcomingOnly?: boolean; now?: number } = {}): EventSummary[] {
  const now = opts.now ?? Date.now();
  releaseExpiredHolds(db, now);
  const rows = opts.upcomingOnly
    ? db.prepare(`${SUMMARY_SELECT} WHERE e.starts_at > ? ORDER BY e.starts_at, e.id`).all(now)
    : db.prepare(`${SUMMARY_SELECT} ORDER BY e.starts_at, e.id`).all();
  return (rows as SummaryRow[]).map(toSummary);
}

function getSummary(db: DB, eventId: number): EventSummary | null {
  const row = db.prepare(`${SUMMARY_SELECT} WHERE e.id = ?`).get(eventId) as SummaryRow | undefined;
  return row ? toSummary(row) : null;
}

/** Public event page data: names only, never emails. */
export function getEventPublic(
  db: DB,
  eventId: number,
  now: number = Date.now()
): {
  event: EventSummary;
  attendees: PublicAttendee[];
  occupied: OccupiedSeat[];
  waitlist: PublicWaitlistEntry[];
} | null {
  releaseExpiredHolds(db, now, eventId);
  // One read transaction so counts and lists come from the same snapshot.
  return db.transaction(() => {
    const event = getSummary(db, eventId);
    if (!event) return null;
    const attendees = db
      .prepare(
        `SELECT id, name, status, seat FROM registrations
         WHERE event_id = ? AND status IN ('held', 'confirmed') ORDER BY seat`
      )
      .all(eventId) as PublicAttendee[];
    const occupied = attendees.map((a) => ({ seat: a.seat, state: a.status }));
    const waitlist = (
      db
        .prepare(
          `SELECT id, name FROM registrations
           WHERE event_id = ? AND status = 'waitlisted' ORDER BY created_at, id`
        )
        .all(eventId) as { id: number; name: string }[]
    ).map((r, i) => ({ ...r, position: i + 1 }));
    return { event, attendees, occupied, waitlist };
  })();
}

/** Organizer view: includes emails, signup times, hold and payment info. No auth in this demo. */
export function getEventOrganizer(
  db: DB,
  eventId: number,
  now: number = Date.now()
): { event: EventSummary; attendees: OrganizerAttendee[]; waitlist: OrganizerWaitlistEntry[] } | null {
  releaseExpiredHolds(db, now, eventId);
  return db.transaction(() => {
    const event = getSummary(db, eventId);
    if (!event) return null;
    const cols = "id, name, email, status, seat, created_at, promoted_at, hold_expires_at, payment_method, confirmed_at";
    const attendees = db
      .prepare(
        `SELECT ${cols} FROM registrations
         WHERE event_id = ? AND status IN ('held', 'confirmed') ORDER BY seat`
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
    return { event, attendees, waitlist };
  })();
}

// ---------- Signup ----------

export type SignupInput = { name: unknown; email: unknown; seat?: unknown };

export type SignupSuccess =
  | { ok: true; status: "held"; seat: number; holdExpiresAt: number; registrationId: number; token: string }
  | { ok: true; status: "waitlisted"; position: number; registrationId: number; token: string };

/**
 * Sign up for an event. Inside one BEGIN IMMEDIATE transaction: release expired
 * holds (so a freed seat goes to the waitlist first, not to this newcomer), check
 * the event is upcoming, check duplicate email, then:
 *   - seats left: the chosen seat must be free -> held on that seat
 *   - no seats left: waitlisted (the chosen seat, if any, is ignored)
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
  // Seat is optional here: it is only required when seats are left (checked below).
  const seat = parseCapacity(input.seat ?? "");

  const emailNorm = normalizeEmail(email);
  const token = newToken();
  const tokenHash = hashToken(token);

  const run = (): SignupSuccess | Failure => {
    const event = getEventRow(db, eventId);
    if (!event) return fail("not_found", "This event does not exist.");
    if (event.starts_at <= now) return fail("event_past", "This event has already started, so signups are closed.");

    expireHoldsInTx(db, now, eventId);

    const existing = db
      .prepare(
        `SELECT id FROM registrations
         WHERE event_id = ? AND email_norm = ? AND status IN ('held', 'confirmed', 'waitlisted')`
      )
      .get(eventId, emailNorm);
    if (existing) {
      return fail(
        "duplicate",
        "This email is already signed up for this event. Use the private link you received to see your status."
      );
    }

    const hasRoom = seatsTaken(db, eventId) < event.capacity;
    const holdExpiresAt = now + holdDurationMs();

    if (hasRoom) {
      if (seat === null || seat < 1 || seat > event.capacity) {
        return fail("invalid_input", "Please pick a free seat on the seat map.", { seat: "Pick a seat." });
      }
      const occupied = db
        .prepare("SELECT 1 FROM registrations WHERE event_id = ? AND seat = ? AND status IN ('held', 'confirmed')")
        .get(eventId, seat);
      if (occupied) {
        return fail("seat_taken", "That seat was just taken by someone else. Please pick another one.");
      }
    }

    const info = db
      .prepare(
        `INSERT INTO registrations
           (event_id, name, email, email_norm, status, seat, token_hash, created_at, hold_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        eventId, name, email, emailNorm,
        hasRoom ? "held" : "waitlisted",
        hasRoom ? seat : null,
        tokenHash, now,
        hasRoom ? holdExpiresAt : null
      );
    const registrationId = Number(info.lastInsertRowid);
    markChanged(eventId);

    if (hasRoom) return { ok: true, status: "held", seat: seat!, holdExpiresAt, registrationId, token };
    const position = waitlistPosition(db, { event_id: eventId, created_at: now, id: registrationId });
    return { ok: true, status: "waitlisted", position, registrationId, token };
  };

  try {
    return writeTx(db, run);
  } catch (err) {
    // Backstop: a partial unique index rejected something the checks above missed.
    if (err instanceof Error && "code" in err && (err as { code: string }).code === "SQLITE_CONSTRAINT_UNIQUE") {
      return err.message.includes(".seat")
        ? fail("seat_taken", "That seat was just taken by someone else. Please pick another one.")
        : fail("duplicate", "This email is already signed up for this event.");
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
    seat: number | null;
    created_at: number;
    promoted_at: number | null;
    hold_expires_at: number | null;
    payment_method: PaymentMethod | null;
    confirmed_at: number | null;
    expired_at: number | null;
    cancelled_at: number | null;
  };
  position: number | null; // waitlist position, only when waitlisted
  event: EventSummary;
  occupied: OccupiedSeat[]; // for drawing the seat map around the person's own seat
};

export function getRegistrationByToken(db: DB, token: string, now: number = Date.now()): RegistrationView | null {
  if (typeof token !== "string" || token === "") return null;
  const tokenHash = hashToken(token);
  const found = getRegByHash(db, tokenHash);
  if (!found) return null;
  releaseExpiredHolds(db, now, found.event_id);

  return db.transaction((): RegistrationView | null => {
    const reg = getRegByHash(db, tokenHash)!;
    const { token_hash: _hash, email_norm: _norm, event_id: _event, ...registration } = reg;
    return {
      registration,
      position: reg.status === "waitlisted" ? waitlistPosition(db, reg) : null,
      event: getSummary(db, reg.event_id)!,
      occupied: occupiedSeats(db, reg.event_id),
    };
  })();
}

// ---------- Mock checkout ----------

/**
 * Finish checkout for a held seat with a mock payment method. Any valid choice
 * succeeds at once: the seat becomes confirmed. No real payment, no card data.
 * Expired holds are released first, so a hold that ran out cannot be paid.
 */
export function checkout(
  db: DB,
  token: string,
  method: unknown,
  now: number = Date.now()
): { ok: true; method: PaymentMethod } | Failure {
  if (typeof token !== "string" || token === "") return fail("invalid_token", "This link is not valid.");
  if (!isPaymentMethod(method)) {
    return fail("invalid_input", "Choose a payment method.", { method: "Choose a payment method." });
  }
  const tokenHash = hashToken(token);

  return writeTx(db, (): { ok: true; method: PaymentMethod } | Failure => {
      const before = getRegByHash(db, tokenHash);
      if (!before) return fail("invalid_token", "This link is not valid.");
      expireHoldsInTx(db, now, before.event_id);
      const reg = getRegByHash(db, tokenHash)!;

      switch (reg.status) {
        case "held":
          break;
        case "expired":
          return fail("hold_expired", "Your hold expired before checkout, so the seat went to the next person.");
        case "confirmed":
          return fail("not_held", "Your seat is already confirmed.");
        case "waitlisted":
          return fail("not_held", "You are still on the waitlist. Checkout opens when a seat is held for you.");
        case "cancelled":
          return fail("already_cancelled", "This signup was cancelled.");
      }
      const event = getEventRow(db, reg.event_id)!;
      if (event.starts_at <= now) return fail("event_past", "This event has already started.");

      db.prepare(
        `UPDATE registrations SET status = 'confirmed', payment_method = ?, confirmed_at = ?, hold_expires_at = NULL
         WHERE id = ? AND status = 'held'`
      ).run(method, now, reg.id);
      markChanged(reg.event_id);
      return { ok: true, method };
    });
}

// ---------- Cancel (+ promote) ----------

export type CancelSuccess = {
  ok: true;
  wasStatus: "held" | "confirmed" | "waitlisted";
  promoted: { id: number; name: string; seat: number }[]; // who got the freed seat, if anyone
};

/**
 * Cancel the registration that owns this token. In the SAME BEGIN IMMEDIATE
 * transaction, if a seat was freed, give it to the first waitlisted person.
 * Either both happen or neither does.
 */
export function cancel(db: DB, token: string, now: number = Date.now()): CancelSuccess | Failure {
  if (typeof token !== "string" || token === "") return fail("invalid_token", "This link is not valid.");
  const tokenHash = hashToken(token);

  return writeTx(db, (): CancelSuccess | Failure => {
      const before = getRegByHash(db, tokenHash);
      if (!before) return fail("invalid_token", "This link is not valid.");
      expireHoldsInTx(db, now, before.event_id);
      const reg = getRegByHash(db, tokenHash)!;

      if (reg.status === "cancelled") return fail("already_cancelled", "This signup was already cancelled.");
      if (reg.status === "expired") return fail("hold_expired", "This hold already expired, so there is nothing to cancel.");

      const event = getEventRow(db, reg.event_id)!;
      if (event.starts_at <= now) {
        return fail("event_past", "This event has already started, so it can no longer be cancelled here.");
      }

      db.prepare(
        "UPDATE registrations SET status = 'cancelled', cancelled_at = ?, hold_expires_at = NULL WHERE id = ?"
      ).run(now, reg.id);
      markChanged(reg.event_id);

      const promoted = reg.status === "waitlisted" ? [] : fillFreeSeats(db, event, now);
      return { ok: true, wasStatus: reg.status, promoted };
    });
}
