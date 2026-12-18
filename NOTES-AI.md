# NOTES-AI

Short log of places where the AI assistant was unsure, made an assumption, or was corrected.

## Step 1: scaffold
- Assumption: `@types/*` packages (node, react, react-dom, better-sqlite3) count as part of the agreed stack (TypeScript), so they were added without asking. No other extra dependencies (no ESLint, no Tailwind, no TS runner).
- Decision: the seed/init script is plain `scripts/init-db.mjs` so it runs with bare `node` and needs no `tsx`. Schema lives in `db/schema.sql` and is shared by the script and `lib/db.ts` (tests use the same file).
- Assumption: timestamps are stored as INTEGER epoch milliseconds (UTC). Simpler to compare than ISO strings; FIFO tie-break is still `id`.
- Assumption: seed rows are inserted directly in the seed script (not through `lib/booking.ts`, which does not exist yet) but follow the same invariants. Seed prints private `/r/<token>` links to the console so seeded attendees can be tested by hand.
- npm 11 printed an "allow-scripts" warning for better-sqlite3's native install script; added `"allowScripts": { "better-sqlite3": true }` to package.json (advisory in this npm version, removes the warning).
- Unsure: `npm run build` also runs the init script via `prebuild` so a fresh clone can build; harmless if the DB exists.
- `next dev` (16.x) writes an `AGENTS.md` file at the project root by itself and puts it back if it is deleted. I left it alone; you decide whether to commit it or add it to `.gitignore`.
