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
const reset = process.argv.includes("--reset");

if (reset) {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
} else if (existsSync(dbPath)) {
  console.log(`[db] ${dbPath} exists, skipping seed (use "npm run reset" to recreate)`);
  process.exit(0);
}

mkdirSync(dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(readFileSync(resolve(root, "db/schema.sql"), "utf8"));

const now = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;

const insertEvent = db.prepare(
  "INSERT INTO events (title, starts_at, capacity, created_at) VALUES (?, ?, ?, ?)"
);
const insertReg = db.prepare(`
  INSERT INTO registrations (event_id, name, email, email_norm, status, token_hash, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);

const links = [];

function addPeople(eventId, capacity, people) {
  people.forEach(([name, email], i) => {
    const token = randomBytes(24).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    const status = i < capacity ? "confirmed" : "waitlisted";
    // Spread signup times a few minutes apart, oldest first.
    const createdAt = now - (people.length - i) * 5 * MIN;
    const e = email.trim();
    insertReg.run(eventId, name, e, e.toLowerCase(), status, hash, createdAt);
    links.push(`  event ${eventId}  ${status.padEnd(10)} ${name.padEnd(16)} /r/${token}`);
  });
}

function seedEvent({ title, inDays, hour, capacity, people }) {
  const d = new Date(now + inDays * DAY);
  d.setHours(hour, 0, 0, 0);
  const { lastInsertRowid } = insertEvent.run(title, d.getTime(), capacity, now - DAY);
  addPeople(Number(lastInsertRowid), capacity, people);
}

db.transaction(() => {
  // Has seats left.
  seedEvent({
    title: "Intro to TypeScript workshop",
    inDays: 7,
    hour: 18,
    capacity: 20,
    people: [
      ["Alice Nguyen", "alice@example.com"],
      ["Bao Tran", "bao@example.com"],
      ["Chloe Martin", "chloe@example.com"],
    ],
  });
  // Already full, with a waitlist.
  seedEvent({
    title: "Rooftop networking night",
    inDays: 3,
    hour: 19,
    capacity: 3,
    people: [
      ["Dan Pham", "dan@example.com"],
      ["Emma Wilson", "emma@example.com"],
      ["Farid Haddad", "farid@example.com"],
      ["Giang Le", "giang@example.com"],
      ["Hana Sato", "hana@example.com"],
    ],
  });
  // One seat left: handy for trying the "last seat" path by hand.
  seedEvent({
    title: "Product design critique",
    inDays: 14,
    hour: 10,
    capacity: 2,
    people: [["Ivan Petrov", "ivan@example.com"]],
  });
})();

db.close();
console.log(`[db] created ${dbPath} with seed data`);
console.log("[db] private status links for seeded attendees (append to http://localhost:3000):");
console.log(links.join("\n"));
