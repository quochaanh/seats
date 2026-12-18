import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb, type DB } from "@/lib/db";
import { cancel, createEvent, getRegistrationByToken, holdDurationMs, onBookingChange, signup } from "@/lib/booking";
import { ALL_EVENTS, eventChannel, startLive, stopLive, subscribe } from "@/lib/live";

let dir: string;
let db: DB;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "seats-live-"));
  db = openDb(path.join(dir, "test.db"));
});

afterEach(() => {
  stopLive();
  vi.useRealTimers();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function makeEvent(capacity: number): number {
  const r = createEvent(db, { title: "Live", startsAt: Date.now() + 24 * 3600_000, capacity });
  if (!r.ok) throw new Error(r.message);
  return r.event.id;
}

describe("real-time updates", () => {
  it("announces committed changes only, per event", () => {
    const eventId = makeEvent(1);
    const seen: number[] = [];
    const off = onBookingChange((id) => seen.push(id));

    const ann = signup(db, eventId, { name: "Ann", email: "ann@example.com", seat: 1 });
    expect(seen).toEqual([eventId]);

    // Rejected writes change nothing, so nothing is announced.
    signup(db, eventId, { name: "Ann", email: "ANN@example.com" }); // duplicate
    signup(db, eventId, { name: "", email: "bad" }); // invalid
    cancel(db, "wrong-token");
    expect(seen).toEqual([eventId]);

    if (!ann.ok) throw new Error("signup failed");
    cancel(db, ann.token);
    expect(seen).toEqual([eventId, eventId]);
    off();
  });

  it("the expiry timer promotes the next person on time, with no page reads, and pushes the change", () => {
    vi.useFakeTimers({ now: new Date("2030-01-01T10:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout"] });
    const eventId = makeEvent(1);
    startLive(db);

    const ann = signup(db, eventId, { name: "Ann", email: "ann@example.com", seat: 1 }); // holds the only seat
    const ben = signup(db, eventId, { name: "Ben", email: "ben@example.com" }); // waitlisted
    if (!ann.ok || !ben.ok) throw new Error("signup failed");

    const pushes = { event: 0, all: 0 };
    const off1 = subscribe(eventChannel(eventId), () => pushes.event++);
    const off2 = subscribe(ALL_EVENTS, () => pushes.all++);

    // Nothing happens before the hold runs out.
    vi.advanceTimersByTime(holdDurationMs() - 1000);
    expect(pushes.event).toBe(0);
    // Read the table directly: going through lib/booking.ts would trigger the lazy expiry itself.
    const statusOf = (name: string) =>
      (db.prepare("SELECT status FROM registrations WHERE name = ?").get(name) as { status: string }).status;
    expect(statusOf("Ben")).toBe("waitlisted");

    // The timer fires right after expiry: Ann expires, Ben gets the seat, subscribers are told.
    vi.advanceTimersByTime(2000);
    expect(statusOf("Ann")).toBe("expired");
    expect(statusOf("Ben")).toBe("held");
    expect(pushes.event).toBeGreaterThanOrEqual(1);
    expect(pushes.all).toBeGreaterThanOrEqual(1);

    // Ben's new hold has its own timer: it expires too if he does nothing.
    vi.advanceTimersByTime(holdDurationMs() + 1000);
    expect(getRegistrationByToken(db, ben.token)!.registration.status).toBe("expired");
    off1();
    off2();
  });
});
