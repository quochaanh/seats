import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import path from "node:path";

export type DB = Database.Database;

const SCHEMA_PATH = path.join(process.cwd(), "db", "schema.sql");

/** Open a SQLite database and make sure the schema exists. Used by the app and by tests. */
export function openDb(file: string): DB {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // Wait instead of failing immediately when another connection holds the write lock.
  db.pragma("busy_timeout = 5000");
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  return db;
}

// One connection per server process. Stored on globalThis so Next.js dev
// hot reloads do not open a new connection on every change.
const g = globalThis as unknown as { __seatsDb?: DB };

export function getDb(): DB {
  if (!g.__seatsDb) {
    const file = path.resolve(process.cwd(), process.env.SEATS_DB_PATH ?? "data/seats.db");
    g.__seatsDb = openDb(file);
  }
  return g.__seatsDb;
}
