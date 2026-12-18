// Real-time plumbing for a single Next.js server process.
//
// 1. Pub/sub: lib/booking.ts announces "event X changed" after each committed write;
//    we fan that out to Server-Sent Events subscribers (app/api/live/route.ts).
//    Messages carry no data, only "something changed", so nothing private leaks;
//    each browser re-renders its page through the normal (authorized) server path.
// 2. Expiry timer: one timer set for the earliest pending hold expiry. When it fires,
//    releaseExpiredHolds() promotes the next waitlisted person on time, even if
//    nobody has a page open. If the process restarts, the lazy check on every
//    read/write in lib/booking.ts still guarantees correctness.
//
// State lives on globalThis because Next.js may load this module more than once
// (separate route bundles, dev hot reload) inside the same process.
import { EventEmitter } from "node:events";
import { nextHoldExpiry, onBookingChange, releaseExpiredHolds } from "./booking";
import type { DB } from "./db";

type LiveState = { emitter: EventEmitter; db?: DB; timer?: ReturnType<typeof setTimeout>; timerAt?: number };

const g = globalThis as unknown as { __seatsLive?: LiveState };
const state: LiveState = (g.__seatsLive ??= { emitter: new EventEmitter().setMaxListeners(0) });

export const ALL_EVENTS = "all";
export const eventChannel = (eventId: number) => `event:${eventId}`;

/** Listen to one channel ("all" or "event:<id>"). Returns an unsubscribe function. */
export function subscribe(channel: string, fn: () => void): () => void {
  state.emitter.on(channel, fn);
  return () => state.emitter.off(channel, fn);
}

// setTimeout breaks above ~24.8 days; re-check at least hourly instead.
const MAX_DELAY_MS = 60 * 60 * 1000;

function scheduleExpiry(): void {
  const db = state.db;
  if (!db) return;
  const next = nextHoldExpiry(db);
  if (next === null) {
    if (state.timer) clearTimeout(state.timer);
    state.timer = undefined;
    state.timerAt = undefined;
    return;
  }
  if (state.timer && state.timerAt === next) return; // already scheduled for this hold
  if (state.timer) clearTimeout(state.timer);
  const delay = Math.min(Math.max(0, next - Date.now()) + 50, MAX_DELAY_MS);
  state.timerAt = next;
  state.timer = setTimeout(() => {
    state.timer = undefined;
    state.timerAt = undefined;
    try {
      releaseExpiredHolds(db); // announces changes, which reschedules via the listener
    } finally {
      scheduleExpiry(); // also covers "nothing expired yet" (clock drift, capped delay)
    }
  }, delay);
  state.timer.unref?.(); // never keep the process alive just for this
}

// Per module instance: each copy of lib/booking.ts has its own listener set.
let wired = false;

/** Connect booking change notifications to SSE subscribers and start the expiry timer. Idempotent. */
export function startLive(db: DB): void {
  if (state.db !== db) {
    stopLive(); // a different database (tests): forget the old timer
    state.db = db;
  }
  if (!wired) {
    wired = true;
    onBookingChange((eventId) => {
      state.emitter.emit(eventChannel(eventId));
      state.emitter.emit(ALL_EVENTS);
      scheduleExpiry();
    });
  }
  if (!state.timer) scheduleExpiry();
}

/** Clear the expiry timer and forget the database (used by tests). */
export function stopLive(): void {
  if (state.timer) clearTimeout(state.timer);
  state.timer = undefined;
  state.timerAt = undefined;
  state.db = undefined;
}
