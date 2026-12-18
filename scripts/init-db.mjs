// Creates the SQLite schema and seed data.
//   node scripts/init-db.mjs          -> only if the DB file does not exist yet (used by predev)
//   node scripts/init-db.mjs --reset  -> delete the DB and recreate schema + seed
//
// Plain JS on purpose: runs with bare `node`, no TS runner dependency.
// Seed rows are written directly (not via lib/booking.ts) but respect the same
// invariants: confirmed <= capacity, waitlist only when full, FIFO timestamps.
import Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = resolve(root, process.env.SEATS_DB_PATH ?? "data/seats.db");
const schemaSql = readFileSync(resolve(root, "db/schema.sql"), "utf8");
const schemaVersion = Number(/PRAGMA user_version = (\d+)/.exec(schemaSql)?.[1] ?? 0);
let reset = process.argv.includes("--reset");

if (!reset && existsSync(dbPath)) {
  const existing = new Database(dbPath, { readonly: true });
  const version = existing.pragma("user_version", { simple: true });
  existing.close();
  if (version === schemaVersion) {
    console.log(`[db] ${dbPath} exists, skipping seed (use "npm run reset" to recreate)`);
    process.exit(0);
  }
  console.log(`[db] schema changed (v${version} -> v${schemaVersion}), recreating local demo DB`);
  reset = true;
}
if (reset) {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
}

mkdirSync(dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(schemaSql);

const now = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;

const insertEvent = db.prepare(
  "INSERT INTO events (title, starts_at, capacity, created_at) VALUES (?, ?, ?, ?)"
);
const insertReg = db.prepare(`
  INSERT INTO registrations
    (event_id, name, email, email_norm, status, seat, token_hash, created_at, hold_expires_at, payment_method, confirmed_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const METHODS = ["venue", "bank_transfer", "card"];
const HOLD_MS = (Number(process.env.SEATS_HOLD_SECONDS) > 0 ? Number(process.env.SEATS_HOLD_SECONDS) : 300) * 1000;

const links = [];

// people: [name, email, seat | null, "confirmed" | "held" | "waitlisted"]
function addPeople(eventId, people) {
  people.forEach(([name, email, seat, status], i) => {
    const token = randomBytes(24).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    // Spread signup times a few minutes apart, oldest first.
    const createdAt = now - (people.length - i) * 5 * MIN;
    const confirmed = status === "confirmed";
    const e = email.trim();
    insertReg.run(
      eventId, name, e, e.toLowerCase(), status, seat, hash, createdAt,
      status === "held" ? now + HOLD_MS : null, // a live hold, so the seat map shows every colour
      confirmed ? METHODS[i % METHODS.length] : null,
      confirmed ? createdAt + MIN : null
    );
    const where = seat ? `seat ${seat}` : "";
    links.push(`  event ${eventId}  ${status.padEnd(10)} ${where.padEnd(8)} ${name.padEnd(16)} /r/${token}`);
  });
}

function seedEvent({ title, inDays, hour, capacity, people }) {
  const d = new Date(now + inDays * DAY);
  d.setHours(hour, 0, 0, 0);
  const { lastInsertRowid } = insertEvent.run(title, d.getTime(), capacity, now - DAY);
  addPeople(Number(lastInsertRowid), people);
}

const NAMES = [
  "Alice Nguyen", "Bao Tran", "Chloe Martin", "Dan Pham", "Emma Wilson", "Farid Haddad",
  "Giang Le", "Hana Sato", "Ivan Petrov", "Julia Costa", "Khoa Vo", "Lena Fischer",
  "Minh Do", "Nora Ali", "Oscar Diaz",
];
let nextName = 0;
const person = (seat, status) => {
  const name = NAMES[nextName++ % NAMES.length];
  return [name, `${name.split(" ")[0].toLowerCase()}@example.com`, seat, status];
};

db.transaction(() => {
  // Seats left, plus one seat currently held (amber on the map) for 5 minutes.
  seedEvent({
    title: "Intro to TypeScript workshop",
    inDays: 7,
    hour: 18,
    capacity: 20,
    people: [person(4, "confirmed"), person(5, "confirmed"), person(15, "confirmed"), person(6, "held")],
  });
  // Every seat sold, with two people on the waitlist.
  seedEvent({
    title: "Rooftop networking night",
    inDays: 3,
    hour: 19,
    capacity: 8,
    people: [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((seat) => person(seat, "confirmed")),
      person(null, "waitlisted"),
      person(null, "waitlisted"),
    ],
  });
  // One seat left (A3): handy for trying the "last seat" path by hand.
  seedEvent({
    title: "Product design critique",
    inDays: 14,
    hour: 10,
    capacity: 6,
    people: [1, 2, 4, 5, 6].map((seat) => person(seat, "confirmed")),
  });
})();

db.close();
console.log(`[db] created ${dbPath} with seed data`);
console.log("[db] private status links for seeded attendees (append to http://localhost:3000):");
console.log(links.join("\n"));
