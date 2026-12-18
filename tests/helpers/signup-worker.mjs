// Runs in a worker thread with its OWN SQLite connection, so signups from several
// workers really compete for the write lock (one process + one connection would
// just run them one after another and prove nothing).
import { parentPort, workerData } from "node:worker_threads";
import Database from "better-sqlite3";

// booking.ts is loaded with Node's built-in TypeScript type stripping.
const { signup } = await import(workerData.bookingUrl);

const db = new Database(workerData.dbFile);
db.pragma("busy_timeout = 10000");
db.pragma("foreign_keys = ON");

// Barrier: wait until the main thread releases all workers at the same moment.
const flag = new Int32Array(workerData.startFlag);
parentPort.postMessage({ type: "ready" });
Atomics.wait(flag, 0, 0);

const results = [];
for (let i = 0; i < workerData.count; i++) {
  const r = signup(db, workerData.eventId, {
    name: `Worker ${workerData.worker} #${i}`,
    email: `w${workerData.worker}-${i}@example.com`,
    seat: workerData.seats[(workerData.worker + i) % workerData.seats.length],
  });
  results.push(r.ok ? r.status : `error:${r.error}`);
}
db.close();
parentPort.postMessage({ type: "done", results });
