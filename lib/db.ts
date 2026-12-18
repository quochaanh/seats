import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import path from "node:path";
import { startLive } from "./live";

export type DB = Database.Database;

// turbopackIgnore: the schema is read at runtime from the project folder; without
// this hint Next traces the whole project for the dynamic path.
const SCHEMA_PATH = path.join(/* turbopackIgnore: true */ process.cwd(), "db", "schema.sql");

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
    const file = path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.SEATS_DB_PATH ?? "data/seats.db");
    g.__seatsDb = openDb(file);
  }
  // Wire real-time updates for this module instance (cheap and idempotent).
  startLive(g.__seatsDb);
  return g.__seatsDb;
}
