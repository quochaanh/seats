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

## Step 5: seat hold + mock checkout
- Decision: two new statuses, `held` (seat taken, checkout pending, has `hold_expires_at`) and `expired`. Seats taken = `held + confirmed`. Direct signup with room left now returns `held`, not `confirmed`, as the feature brief asks; the result screen headline is "Seat held: confirm it to keep it".
- Decision: hold duration comes from `SEATS_HOLD_SECONDS` (default 300). Tests do not need it: they pass `now` to move time forward.
- Decision: expiry is lazy. `releaseExpiredHolds` runs inside every write transaction (signup, checkout, cancel). Read paths call `refreshHolds`, which only opens a `BEGIN IMMEDIATE` transaction when an expired hold actually exists, so normal reads stay read-only.
- Decision: a promoted person's hold starts at the moment the promotion is applied (`now`), not at the previous hold's exact expiry time, so they always get the full window.
- Decision: expiry is applied *before* signup inside the same transaction, so a seat freed by an expired hold goes to the waitlist, not to the newcomer. Added a test for this.
- Decision: no promotion or checkout after the event has started.
- Schema change: added `PRAGMA user_version = 2` to `schema.sql`; `init-db.mjs` recreates an older local demo DB automatically. This avoids a confusing crash when someone pulls the change over an old `data/seats.db`.
- Gotcha I hit: the checkout form is a client component and must not import `lib/booking.ts` (it imports `node:crypto`), so the server page passes the payment methods to it as props.
- Re-ran the "break it on purpose" check on the new code: without a transaction the concurrency test fails (8 seats given for 3); with deferred `BEGIN` it fails with `database is locked`.
- Production build: Next printed "Dynamic filesystem access causes tracing of the whole project" because `lib/db.ts` builds paths from `process.cwd()`. Added `/* turbopackIgnore: true */` hints there; the warning is gone and `npm run build` + `next start` serve all pages.
- Correction: in chat I first reported 13 tests after step 5; the real count is 12 (9 earlier + 3 new).
- Checked by hand in Chrome with `SEATS_HOLD_SECONDS=20`: A's hold counted down and expired; B (waitlisted, in another tab) was promoted automatically with a fresh countdown; B picked "Card" → confirmed; A's page showed "Your seat hold expired"; organizer pages showed taken / confirmed / held / waiting and the payment method. No console errors.
- Not covered by the browser check: the organizer "Held" badge while a hold is live (covered by code review only).

## Rejected by the user: "keep polling" → real-time updates
- **What the AI said:** it claimed the brief allowed "simple polling, no websockets", and recommended keeping 5-second polling and only polishing two small gaps.
- **Why that was wrong / not good enough:**
  1. The claim was inaccurate. The MOVIQ brief (PDF) says nothing about real-time, polling or websockets. That line came from the user's own working prompt, and only for the status page. The AI presented it as a requirement from the assessment without checking the source.
  2. Polling works badly with the seat-hold feature. A promoted person only learns about their hold on the next poll (up to 5 s late, or never if the tab is in the background), and expiry only happens when someone reads the event. With a time-limited hold, those seconds belong to the person holding the seat.
- **What we do instead:** push updates with Server-Sent Events (no extra dependency). Every committed booking change notifies open pages of that event, which re-render at once. A server-side timer releases each hold right when it expires, so the next person is promoted on time even if nobody has a page open. Lazy expiry on read/write stays as the safety net.
- **Lesson:** check claims about the requirements against the original document before using them to justify a design choice.

## Real-time with Server-Sent Events
- Design: `lib/booking.ts` collects the changed event ids during a write transaction and announces them only after commit (`writeTx`); a rollback announces nothing. `lib/live.ts` turns that into SSE pings and runs one in-process timer for the earliest hold expiry. The lazy release on read/write is still the source of truth.
- Pings carry no data on purpose: anyone can open `/api/live?event=1`, so it must not reveal names or emails; pages re-render through their own authorized server path.
- Bug caught in my own first version: the listener captured the DB handle from the first `startLive()` call. Harmless in the app (one DB), but wrong with a fresh DB per test. Fixed by keeping the current DB in shared state.
- Verified: (1) with the timer disabled, the new timer test fails; (2) live run with `SEATS_HOLD_SECONDS=20` and nobody viewing the expired person's page: hold ended 09:44:58.637, next person promoted 09:44:58.688, SSE `change` received in the same second, and the waitlisted tab switched to "A seat opened up" by itself.
- `npm run build` lists `/api/live` as a dynamic route; no build warnings from the project.

## Changed by the user: confirm-on-signup → cinema-style seat selection
- **What the AI proposed:** to match the brief literally ("If there is room they are confirmed"), confirm direct signups at once and use the 5-minute hold only for people promoted from the waitlist.
- **What the user decided instead:** model it like choosing seats at a cinema. Each event has a seat map; you can only pick a free seat; held seats (someone is checking out) and sold seats cannot be picked; a colour legend explains the states. Picking a seat holds it for 5 minutes; paying (mock) locks it. If the person does not pay in time, the seat is released, so others can see and pick it, which matters when it is a good seat.
- **Assumptions the AI made to fit the brief (to confirm with the user):** the waitlist still exists when every seat is taken; when a seat frees up and someone is waiting, the first person on the waitlist automatically gets a hold on that exact seat (the brief requires automatic promotion); only when nobody is waiting does the seat become free for anyone to pick. Seat maps use rows of 10 (A1, A2, …), so capacity is capped at 500.
- This intentionally changes the brief's "room left → confirmed" rule into "room left → hold → pay → confirmed"; the README explains why.

## Seat selection: what was checked
- Break-on-purpose checks were re-run on the seat model, and the result changed, so the README was corrected rather than reusing the old sentence: with no transaction, the unique `(event_id, seat)` index alone still prevents overselling (test passes); with deferred `BEGIN` → `database is locked`; with neither the transaction nor the index → 8 people got 3 seats.
- Mistake caught during the browser check: I ran `npm run reset` while the dev server was running. The server kept its connection to the deleted file and served stale data. Restarted the server and added a note to the README.
- Fixed after the browser check: the legend said "max 5 min" even with a 30-second hold (now uses the configured duration); a full event showed no seat map at all (now shows it read-only, so late visitors see why they are waitlisted).
- Checked in Chrome (30 s hold): two tabs on the same event; tab 1 selected A9 without submitting, tab 2 held A9 → tab 1 turned A9 amber at once, cleared the selection and showed "Seat A9 was just taken". After 30 s without payment A9 turned free again and tab 2 showed "Your seat hold expired". Then: hold A7 → pay → "You're confirmed: seat A7"; organizer map and table show seats, holds and payment methods; full event shows a read-only map and the waitlist. No console errors.

## Packaging and submission
- Added `npm run demo` (= `npm install && npm run dev`): npm can run a script before `node_modules` exists, so a reviewer needs one command. Checked on a clean copy containing only the tracked files: installed, seeded and served every page in about 5 s.
- `ANSWERS.md` holds the user's own Part 1 answers, pasted verbatim. On the user's request I edited only answer 2: named it a "storefront" editor and spelled out the security risk of a hardcoded domain list (a removed merchant's domain stays trusted). Facts unchanged.
- README "AI usage notes" and "Time spent" were written at the user's request, from this log and from folder/commit timestamps.
