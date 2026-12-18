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

## Step 2: booking module + tests
- Decision: every `lib/booking.ts` function takes the DB handle as its first argument and an optional `now` (ms), so tests use a fresh temp DB and can control time. Results are `{ ok: true, ... } | { ok: false, error, message, fieldErrors? }` instead of exceptions, so the UI can show one clear outcome.
- Concurrency test: one connection in one process runs signups one after another (better-sqlite3 is synchronous), so that would prove nothing. The test instead starts 6 worker threads, each with its own connection, held at a barrier and released together (30 people racing for 3 seats). The workers load `booking.ts` with Node's built-in type stripping, so `booking.ts` uses only erasable TS syntax and only a type import from `./db`.
- Checked that the test really catches bugs by breaking the code on purpose: without a transaction it confirmed 8 people for 3 seats (oversold); with plain `BEGIN` (deferred) it threw `database is locked` errors. With `BEGIN IMMEDIATE` + `busy_timeout` all 30 succeed and exactly 3 are confirmed.
- Added `"type": "module"` to package.json to remove Node's "module type not specified" warning when workers load `booking.ts`. Next.js, Vitest and the `.mjs` seed script work with it.
- Assumption: cancelling is refused once the event has started (`event_past`), same as signup. Not in the brief; promoting someone into an event that already started is pointless.
- Assumption: a person who cancelled may sign up again with the same email; they get a new row and go to the back of the queue.
- Assumption: the duplicate-email message says the email is already signed up but not whether that person is confirmed or waitlisted, so status cannot be learned from an email alone.
- Assumption: `createEvent` takes `startsAt` as epoch ms or an ISO string with a timezone. The form (step 3) should send a timezone-aware value, because `datetime-local` has no timezone.
- Added a few tests beyond the 5 required: validation, past-event signup, re-signup after cancel, and "public view never contains an email".

## Step 3: pages
- Decision: the signup result screen *is* the private status page. After a successful signup the server redirects to `/r/<token>?new=1`, which shows exactly one outcome headline ("You're confirmed" or "Event is full: you're #N on the waitlist") and a highlighted "Keep this link" box. Errors (duplicate, past event, invalid input) stay on the event page next to the form, and the typed values are kept.
- Decision: polling uses `router.refresh()` every 5 s (only while the tab is visible) on the status page, the public event page and the organizer event page. No API route was needed.
- Decision: the status page sets `referrer: no-referrer` and `noindex`, because the URL contains the secret token.
- Decision: cancelling has a two-step in-page confirm ("Cancel my spot" → "Yes, cancel"), not a browser `confirm()` dialog.
- Assumption: dates are shown in the server's timezone (same machine in this local demo). The create form converts the `datetime-local` value to ISO in the browser, so the stored time is correct.
- Assumption: the public list shows only upcoming events; the organizer list shows all events, with started ones greyed out.
- Checked by hand in Chrome: confirmed signup, duplicate email (different case + spaces) rejected, full event → waitlist #1, cancel in one tab → the waitlisted person's page switched to "You're confirmed" by itself, create-event validation errors, create event, organizer tables with emails. No browser console errors.

## Step 4: README + ANSWERS template
- I did not have the Part 1 question texts, so `ANSWERS.md` uses headings "Question 1–4" with placeholders for the question and answer. Links has the repo URL and an empty line.
- Added `"engines": { "node": ">=22.18" }`: the concurrency test loads `lib/booking.ts` in worker threads with Node's built-in type stripping, which is on by default only from Node 22.18 / 23.6. The app itself does not depend on it.
- Checked a fresh `git clone` → `npm install` → `npm run dev` → `npm test` in a temp folder: seed created, pages served, 9/9 tests pass. npm prints an advisory "allow-scripts" warning for `fsevents` (an optional macOS dependency of Vitest); I left it alone.
- "Time spent" and "AI usage notes" in the README are placeholders for you.
