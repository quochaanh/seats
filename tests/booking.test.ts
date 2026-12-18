import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { openDb, type DB } from "@/lib/db";
import {
  cancel,
  checkout,
  createEvent,
  holdDurationMs,
  getEventOrganizer,
  getEventPublic,
  getRegistrationByToken,
  signup,
} from "@/lib/booking";

const HOUR = 60 * 60 * 1000;

let dir: string;
let dbFile: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "seats-test-"));
  dbFile = path.join(dir, "test.db");
  db = openDb(dbFile);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function makeEvent(capacity: number, startsAt = Date.now() + 24 * HOUR): number {
  const r = createEvent(db, { title: "Test event", startsAt, capacity });
  if (!r.ok) throw new Error(r.message);
  return r.event.id;
}

/** Lowest seat nobody holds (like a person picking the first free seat on the map), or null. */
function firstFreeSeat(eventId: number): number | null {
  const { capacity } = db.prepare("SELECT capacity FROM events WHERE id = ?").get(eventId) as { capacity: number };
  const taken = new Set(
    (
      db
        .prepare("SELECT seat FROM registrations WHERE event_id = ? AND status IN ('held', 'confirmed')")
        .all(eventId) as { seat: number }[]
    ).map((r) => r.seat)
  );
  for (let seat = 1; seat <= capacity; seat++) if (!taken.has(seat)) return seat;
  return null;
}

function mustSignup(eventId: number, name: string, now?: number) {
  const seat = firstFreeSeat(eventId);
  const r = signup(db, eventId, { name, email: `${name.toLowerCase()}@example.com`, seat }, now);
  if (!r.ok) throw new Error(`${name}: ${r.message}`);
  return r;
}

function countStatus(eventId: number, ...statuses: string[]): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM registrations
         WHERE event_id = ? AND status IN (${statuses.map(() => "?").join(", ")})`
      )
      .get(eventId, ...statuses) as { n: number }
  ).n;
}

/** Seats taken = held (checkout pending) + confirmed. */
const taken = (eventId: number) => countStatus(eventId, "held", "confirmed");

describe("concurrency", () => {
  it("concurrent signups for the last seats never exceed capacity", async () => {
    const capacity = 5;
    const eventId = makeEvent(capacity);
    mustSignup(eventId, "Early1");
    mustSignup(eventId, "Early2"); // 3 seats left

    const WORKERS = 6;
    const PER_WORKER = 5; // 30 people race for 3 seats
    const startFlag = new SharedArrayBuffer(4);
    const bookingUrl = pathToFileURL(path.resolve("lib/booking.ts")).href;
    const workerFile = path.resolve("tests/helpers/signup-worker.mjs");

    const readies: Promise<void>[] = [];
    const dones: Promise<string[]>[] = [];
    const workers: Worker[] = [];
    for (let w = 0; w < WORKERS; w++) {
      const worker = new Worker(workerFile, {
        // Every worker goes for the same 3 free seats (3, 4, 5), so they collide on purpose.
        workerData: { dbFile, eventId, count: PER_WORKER, worker: w, startFlag, bookingUrl, seats: [3, 4, 5] },
      });
      workers.push(worker);
      let ready!: () => void;
      readies.push(new Promise((res) => (ready = res)));
      dones.push(
        new Promise((resolve, reject) => {
          worker.on("message", (m) => (m.type === "ready" ? ready() : resolve(m.results)));
          worker.on("error", reject);
        })
      );
    }
    await Promise.all(readies);
    const flag = new Int32Array(startFlag);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0); // release all workers at once

    const results = (await Promise.all(dones)).flat();
    await Promise.all(workers.map((w) => w.terminate()));

    expect(results).toHaveLength(WORKERS * PER_WORKER);
    // Losers either hit a seat someone just took, or (once full) join the waitlist. Nothing else.
    expect(results.filter((r) => r.startsWith("error") && r !== "error:seat_taken")).toEqual([]);
    expect(results.filter((r) => r === "held")).toHaveLength(3);
    expect(taken(eventId)).toBe(capacity);
    const waitlisted = results.filter((r) => r === "waitlisted").length;
    expect(countStatus(eventId, "waitlisted")).toBe(waitlisted);

    // Every seat 1..5 has exactly one person.
    const seats = (
      db
        .prepare("SELECT seat FROM registrations WHERE event_id = ? AND status IN ('held', 'confirmed') ORDER BY seat")
        .all(eventId) as { seat: number }[]
    ).map((r) => r.seat);
    expect(seats).toEqual([1, 2, 3, 4, 5]);

    // Waitlist positions are a clean 1..N sequence.
    const view = getEventPublic(db, eventId)!;
    expect(view.waitlist.map((w) => w.position)).toEqual(Array.from({ length: waitlisted }, (_, i) => i + 1));
  }, 30_000);
});

describe("waitlist", () => {
  it("full event: next signup goes to the waitlist with the correct position", () => {
    const eventId = makeEvent(2);
    expect(mustSignup(eventId, "Ann").status).toBe("held");
    expect(mustSignup(eventId, "Ben").status).toBe("held");

    const c = mustSignup(eventId, "Cat");
    expect(c).toMatchObject({ status: "waitlisted", position: 1 });
    const d = mustSignup(eventId, "Dan");
    expect(d).toMatchObject({ status: "waitlisted", position: 2 });

    const view = getEventPublic(db, eventId)!;
    expect(view.event).toMatchObject({ taken_count: 2, seats_left: 0, is_full: true, waitlist_count: 2 });
    expect(getRegistrationByToken(db, d.token)!.position).toBe(2);
  });

  it("cancel promotes the first waitlisted person (FIFO, tie-break by id) and positions update", () => {
    const eventId = makeEvent(1);
    const t = Date.now();
    const ann = mustSignup(eventId, "Ann", t);
    // Ben and Cat sign up in the same millisecond: id decides the order.
    const ben = mustSignup(eventId, "Ben", t + 1);
    const cat = mustSignup(eventId, "Cat", t + 1);
    const dan = mustSignup(eventId, "Dan", t + 2);

    const r = cancel(db, ann.token);
    expect(r).toMatchObject({ ok: true, wasStatus: "held", promoted: [{ name: "Ben" }] });

    expect(getRegistrationByToken(db, ann.token)!.registration.status).toBe("cancelled");
    const benView = getRegistrationByToken(db, ben.token)!;
    expect(benView.registration.status).toBe("held"); // promoted: seat held for checkout
    expect(benView.registration.promoted_at).not.toBeNull();
    expect(getRegistrationByToken(db, cat.token)!.position).toBe(1);
    expect(getRegistrationByToken(db, dan.token)!.position).toBe(2);
    expect(taken(eventId)).toBe(1);

    // Cancelling a waitlisted person frees no seat: nobody is promoted, Dan moves up.
    expect(cancel(db, cat.token)).toMatchObject({ ok: true, wasStatus: "waitlisted", promoted: [] });
    expect(getRegistrationByToken(db, dan.token)!.position).toBe(1);
    expect(taken(eventId)).toBe(1);
  });
});

describe("seat hold + mock checkout", () => {
  it("an expired hold is released to the next waitlisted person in FIFO order", () => {
    const eventId = makeEvent(1);
    const t = Date.now();
    const ann = mustSignup(eventId, "Ann", t); // holds the only seat (A1)
    const ben = mustSignup(eventId, "Ben", t + 1);
    const cat = mustSignup(eventId, "Cat", t + 2);
    expect(ann.status).toBe("held");

    // Just before expiry nothing changes.
    const justBefore = t + holdDurationMs() - 1;
    expect(getRegistrationByToken(db, ann.token, justBefore)!.registration.status).toBe("held");

    // After expiry, any read releases the hold lazily: Ann expires, Ben (first in line) gets the seat.
    const after = t + holdDurationMs();
    const view = getEventPublic(db, eventId, after)!;
    // Ben gets Ann's exact seat back as a hold.
    expect(view.attendees).toEqual([{ id: ben.registrationId, name: "Ben", status: "held", seat: 1 }]);
    expect(view.waitlist.map((w) => w.name)).toEqual(["Cat"]);
    expect(getRegistrationByToken(db, ann.token, after)!.registration.status).toBe("expired");
    const benView = getRegistrationByToken(db, ben.token, after)!;
    expect(benView.registration.promoted_at).toBe(after);
    expect(benView.registration.hold_expires_at).toBe(after + holdDurationMs()); // fresh hold
    expect(getRegistrationByToken(db, cat.token, after)!.position).toBe(1);
    expect(taken(eventId)).toBe(1);

    // Ann can no longer check out; Ben can, with any mock method.
    expect(checkout(db, ann.token, "card", after)).toMatchObject({ ok: false, error: "hold_expired" });
    expect(checkout(db, ben.token, "bank_transfer", after + 1)).toEqual({ ok: true, method: "bank_transfer" });
    const paid = getRegistrationByToken(db, ben.token, after + 2)!.registration;
    expect(paid).toMatchObject({ status: "confirmed", payment_method: "bank_transfer", hold_expires_at: null });

    // A confirmed seat never expires.
    expect(getRegistrationByToken(db, ben.token, after + 10 * holdDurationMs())!.registration.status).toBe("confirmed");
  });

  it("expiry is applied before a new signup, so the freed seat goes to the waitlist, not the newcomer", () => {
    const eventId = makeEvent(1);
    const t = Date.now();
    mustSignup(eventId, "Ann", t);
    const ben = mustSignup(eventId, "Ben", t + 1);
    const newcomer = signup(db, eventId, { name: "Zed", email: "zed@example.com", seat: 1 }, t + holdDurationMs() + 5);
    expect(newcomer).toMatchObject({ ok: true, status: "waitlisted", position: 1 });
    expect(getRegistrationByToken(db, ben.token, t + holdDurationMs() + 6)!.registration.status).toBe("held");
  });

  it("rejects an unknown payment method", () => {
    const eventId = makeEvent(1);
    const ann = mustSignup(eventId, "Ann");
    expect(checkout(db, ann.token, "bitcoin")).toMatchObject({ ok: false, error: "invalid_input" });
    expect(checkout(db, ann.token, "venue")).toMatchObject({ ok: true });
    expect(checkout(db, ann.token, "venue")).toMatchObject({ ok: false, error: "not_held" });
  });
});

describe("seat selection", () => {
  it("a seat can only be held by one person; others must pick a free seat", () => {
    const eventId = makeEvent(3);
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com", seat: 2 })).toMatchObject({ ok: true, seat: 2 });
    expect(signup(db, eventId, { name: "Ben", email: "ben@example.com", seat: 2 })).toMatchObject({
      ok: false,
      error: "seat_taken",
    });
    expect(signup(db, eventId, { name: "Ben", email: "ben@example.com", seat: 3 })).toMatchObject({ ok: true, seat: 3 });

    // The public seat map shows which seats are taken, without any names or emails.
    expect(getEventPublic(db, eventId)!.occupied).toEqual([
      { seat: 2, state: "held" },
      { seat: 3, state: "held" },
    ]);
  });

  it("an expired hold frees the seat for anyone when nobody is waiting", () => {
    const eventId = makeEvent(2);
    const t = Date.now();
    mustSignup(eventId, "Ann", t); // seat 1
    const later = t + holdDurationMs();
    expect(getEventPublic(db, eventId, later)!.occupied).toEqual([]);
    expect(signup(db, eventId, { name: "Ben", email: "ben@example.com", seat: 1 }, later)).toMatchObject({ ok: true, seat: 1 });
  });
});

describe("duplicates", () => {
  it("rejects a second active signup with the same email (case-insensitive, trimmed)", () => {
    const eventId = makeEvent(5);
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com", seat: 1 }).ok).toBe(true);

    const dup = signup(db, eventId, { name: "Ann again", email: "  ANN@Example.COM ", seat: 2 });
    expect(dup).toMatchObject({ ok: false, error: "duplicate" });
    expect(countStatus(eventId, "held", "confirmed", "waitlisted")).toBe(1);
  });

  it("allows signing up again after cancelling", () => {
    const eventId = makeEvent(5);
    const first = mustSignup(eventId, "Ann");
    expect(cancel(db, first.token).ok).toBe(true);
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com", seat: 1 }).ok).toBe(true);
  });
});

describe("authorization", () => {
  it("cancel with a wrong token fails and changes nothing", () => {
    const eventId = makeEvent(1);
    const ann = mustSignup(eventId, "Ann");
    mustSignup(eventId, "Ben");

    expect(cancel(db, "not-a-real-token")).toMatchObject({ ok: false, error: "invalid_token" });
    expect(cancel(db, "")).toMatchObject({ ok: false, error: "invalid_token" });
    expect(getRegistrationByToken(db, ann.token)!.registration.status).toBe("held");
    expect(countStatus(eventId, "waitlisted")).toBe(1);
    expect(checkout(db, "not-a-real-token", "card")).toMatchObject({ ok: false, error: "invalid_token" });

    // The raw token is never stored, only its hash.
    const stored = db.prepare("SELECT token_hash FROM registrations").all() as { token_hash: string }[];
    expect(stored.some((r) => r.token_hash === ann.token)).toBe(false);

    // Cancelling twice is rejected clearly.
    expect(cancel(db, ann.token).ok).toBe(true);
    expect(cancel(db, ann.token)).toMatchObject({ ok: false, error: "already_cancelled" });
  });
});

describe("validation", () => {
  it("rejects bad event input", () => {
    const past = Date.now() - HOUR;
    const r = createEvent(db, { title: "  ", startsAt: past, capacity: 0 });
    expect(r).toMatchObject({ ok: false, error: "invalid_input" });
    if (!r.ok) expect(Object.keys(r.fieldErrors!).sort()).toEqual(["capacity", "startsAt", "title"]);
    expect(createEvent(db, { title: "x", startsAt: Date.now() + HOUR, capacity: "2.5" }).ok).toBe(false);
    expect(createEvent(db, { title: "x", startsAt: "not a date", capacity: 3 }).ok).toBe(false);
  });

  it("rejects bad signup input and signups for past events", () => {
    const eventId = makeEvent(3);
    expect(signup(db, eventId, { name: "", email: "nope" })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(signup(db, 9999, { name: "Ann", email: "ann@example.com", seat: 1 })).toMatchObject({ error: "not_found" });
    // Seats are left, so a seat must be picked, and it must exist.
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com" })).toMatchObject({ error: "invalid_input" });
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com", seat: 4 })).toMatchObject({ error: "invalid_input" });

    const now = Date.now();
    const soon = makeEvent(3, now + 1000);
    expect(signup(db, soon, { name: "Ann", email: "ann@example.com", seat: 1 }, now + 2000)).toMatchObject({
      ok: false,
      error: "event_past",
    });
  });

  it("public view never exposes emails; organizer view does", () => {
    const eventId = makeEvent(1);
    mustSignup(eventId, "Ann");
    mustSignup(eventId, "Ben");
    expect(JSON.stringify(getEventPublic(db, eventId))).not.toContain("@");
    expect(getEventOrganizer(db, eventId)!.waitlist[0]).toMatchObject({ email: "ben@example.com", position: 1 });
  });
});
