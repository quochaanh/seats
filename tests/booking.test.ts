import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { openDb, type DB } from "@/lib/db";
import {
  cancel,
  createEvent,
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

function mustSignup(eventId: number, name: string, now?: number) {
  const r = signup(db, eventId, { name, email: `${name.toLowerCase()}@example.com` }, now);
  if (!r.ok) throw new Error(`${name}: ${r.message}`);
  return r;
}

function countStatus(eventId: number, status: string): number {
  return (
    db
      .prepare("SELECT COUNT(*) AS n FROM registrations WHERE event_id = ? AND status = ?")
      .get(eventId, status) as { n: number }
  ).n;
}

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
        workerData: { dbFile, eventId, count: PER_WORKER, worker: w, startFlag, bookingUrl },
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
    expect(results.filter((r) => r.startsWith("error"))).toEqual([]);
    expect(results.filter((r) => r === "confirmed")).toHaveLength(3);
    expect(countStatus(eventId, "confirmed")).toBe(capacity);
    expect(countStatus(eventId, "waitlisted")).toBe(WORKERS * PER_WORKER - 3);

    // Waitlist positions are a clean 1..N sequence.
    const view = getEventPublic(db, eventId)!;
    expect(view.waitlist.map((w) => w.position)).toEqual(
      Array.from({ length: WORKERS * PER_WORKER - 3 }, (_, i) => i + 1)
    );
  }, 30_000);
});

describe("waitlist", () => {
  it("full event: next signup goes to the waitlist with the correct position", () => {
    const eventId = makeEvent(2);
    expect(mustSignup(eventId, "Ann").status).toBe("confirmed");
    expect(mustSignup(eventId, "Ben").status).toBe("confirmed");

    const c = mustSignup(eventId, "Cat");
    expect(c).toMatchObject({ status: "waitlisted", position: 1 });
    const d = mustSignup(eventId, "Dan");
    expect(d).toMatchObject({ status: "waitlisted", position: 2 });

    const view = getEventPublic(db, eventId)!;
    expect(view.event).toMatchObject({ confirmed_count: 2, seats_left: 0, is_full: true, waitlist_count: 2 });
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
    expect(r).toMatchObject({ ok: true, wasStatus: "confirmed", promoted: [{ name: "Ben" }] });

    expect(getRegistrationByToken(db, ann.token)!.registration.status).toBe("cancelled");
    const benView = getRegistrationByToken(db, ben.token)!;
    expect(benView.registration.status).toBe("confirmed");
    expect(benView.registration.promoted_at).not.toBeNull();
    expect(getRegistrationByToken(db, cat.token)!.position).toBe(1);
    expect(getRegistrationByToken(db, dan.token)!.position).toBe(2);
    expect(countStatus(eventId, "confirmed")).toBe(1);

    // Cancelling a waitlisted person frees no seat: nobody is promoted, Dan moves up.
    expect(cancel(db, cat.token)).toMatchObject({ ok: true, wasStatus: "waitlisted", promoted: [] });
    expect(getRegistrationByToken(db, dan.token)!.position).toBe(1);
    expect(countStatus(eventId, "confirmed")).toBe(1);
  });
});

describe("duplicates", () => {
  it("rejects a second active signup with the same email (case-insensitive, trimmed)", () => {
    const eventId = makeEvent(5);
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com" }).ok).toBe(true);

    const dup = signup(db, eventId, { name: "Ann again", email: "  ANN@Example.COM " });
    expect(dup).toMatchObject({ ok: false, error: "duplicate" });
    expect(countStatus(eventId, "confirmed")).toBe(1);
  });

  it("allows signing up again after cancelling", () => {
    const eventId = makeEvent(5);
    const first = mustSignup(eventId, "Ann");
    expect(cancel(db, first.token).ok).toBe(true);
    expect(signup(db, eventId, { name: "Ann", email: "ann@example.com" }).ok).toBe(true);
  });
});

describe("authorization", () => {
  it("cancel with a wrong token fails and changes nothing", () => {
    const eventId = makeEvent(1);
    const ann = mustSignup(eventId, "Ann");
    mustSignup(eventId, "Ben");

    expect(cancel(db, "not-a-real-token")).toMatchObject({ ok: false, error: "invalid_token" });
    expect(cancel(db, "")).toMatchObject({ ok: false, error: "invalid_token" });
    expect(getRegistrationByToken(db, ann.token)!.registration.status).toBe("confirmed");
    expect(countStatus(eventId, "waitlisted")).toBe(1);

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
    expect(signup(db, 9999, { name: "Ann", email: "ann@example.com" })).toMatchObject({ error: "not_found" });

    const now = Date.now();
    const soon = makeEvent(3, now + 1000);
    expect(signup(db, soon, { name: "Ann", email: "ann@example.com" }, now + 2000)).toMatchObject({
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
