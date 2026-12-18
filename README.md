# Seats: event signup with capacity and waitlist

Organizers create events with limited capacity. Attendees sign up with name + email. When an event is full, new signups join a waitlist. When someone cancels, the first person on the waitlist is promoted automatically.

Extra feature: **cinema-style seat selection with a timed hold + mock checkout**. Attendees pick a free seat on a seat map; it is *held* for a few minutes until they choose a (mock) payment method, then it is sold. If they don't pay in time, the seat is released to the next person on the waitlist, or back to the map for anyone. Everything updates live. See [Extra feature](#extra-feature-seat-selection-with-a-timed-hold--mock-checkout).

Stack: Next.js (App Router) + TypeScript, SQLite via better-sqlite3, Vitest. Plain CSS. Runs locally only.

Part 1 answers: see [ANSWERS.md](ANSWERS.md).

## Quick start (one command)

Requires Node.js **22.18 or newer** (developed on Node 24). From the project folder (git clone or the unzipped package):

```bash
npm run demo
```

This installs dependencies, creates the SQLite database with seed data, and starts the app at **http://localhost:3000**. Nothing else is needed: no Docker, no database server, no environment variables. Open the same event in two browser tabs to see seats update live.

Tip: `SEATS_HOLD_SECONDS=60 npm run demo` shortens the seat hold from 5 minutes to 60 seconds, so you can watch a hold expire and the seat being released.

## How to run

The same thing in two steps:

```bash
npm install
npm run dev        # http://localhost:3000
```

`npm run dev` first runs `predev`, which creates `data/seats.db` with the schema and seed data **only if the file does not exist yet**. The terminal prints a private status link (`/r/...`) for every seeded attendee, so you can open their status pages.

| Command | What it does |
| --- | --- |
| `npm run demo` | `npm install` + `npm run dev` in one command |
| `npm run dev` | Create DB + seed if missing, then start the dev server |
| `npm run reset` | Delete the DB and recreate schema + seed data |
| `npm test` | Run the Vitest suite against `lib/booking.ts` (fresh temp DB per test) |
| `npm run typecheck` | `tsc --noEmit` |
| `SEATS_HOLD_SECONDS=30 npm run dev` | Same as `dev`, with a 30-second seat hold instead of 5 minutes (to watch a hold expire) |

If the schema changed since your local DB was created, `predev` notices (via SQLite `user_version`) and recreates the demo DB. Stop the dev server before `npm run reset`: a running server keeps its connection to the old (deleted) file.

Seed data (dates are relative to when you seed):

- **Intro to TypeScript workshop**: 20 seats, 3 sold, 1 held for the next 5 minutes (so the map shows every colour), 16 free
- **Rooftop networking night**: 8 seats, all sold, 2 people on the waitlist (full)
- **Product design critique**: 6 seats, 5 sold, only A3 free (to try the "last seat" path by hand)

### Quick demo path

Start with `SEATS_HOLD_SECONDS=30 npm run dev` to see expiry quickly.

1. Open **Intro to TypeScript workshop** in two tabs. In tab 1, click seat A9 (do not submit yet). In tab 2, pick A9 and hold it: tab 1 turns A9 amber at once and says it was just taken.
2. Tab 2 now shows "Seat A9 is held: pay to keep it" with a countdown. Do nothing: when time runs out, A9 turns free again on every open map.
3. Pick a seat again, enter name + email, then choose a payment method and "Pay and confirm my seat": "You're confirmed: seat A…".
4. Sign up again with the same email in different case: clear duplicate error.
5. Open **Product design critique**, take the last seat (A3), then sign up from another tab: "Event is full: you're #1 on the waitlist". Let the A3 hold expire (or cancel it): the waitlisted tab switches by itself to "A seat opened up: A3 is held for you".
6. Open **/organizer** to see sold / held / waiting counts, a seat map with names on hover, emails, signup times and chosen payment methods, and to create an event.

## Pages

| Route | Who | Shows |
| --- | --- | --- |
| `/` | Public | Upcoming events with "Full" / "N seats left" and number waiting |
| `/events/[id]` | Public | Title, date/time, "X / Y seats taken", seats left, Full badge, number waiting, seat map with colour legend (free / your choice / held / sold), attendee names with seat, waitlist in order, signup form. Updates live |
| `/r/[token]` | Token holder | Signup result and personal status (seat held with countdown / confirmed / waitlisted #N / expired / cancelled), own seat on the map, mock checkout, private link, Cancel. Updates live |
| `/organizer` | Organizer (no login) | All events with taken / capacity, confirmed, held and waiting; create event |
| `/organizer/events/[id]` | Organizer (no login) | Seat map (names on hover), seat holders with seat, emails, signup times, status (held until… / confirmed) and payment method; waitlist with emails; who was promoted and when |

## Where the logic lives

- `lib/booking.ts`: **all** booking rules (validation, signup, seat holds and their expiry, mock checkout, waitlist position, cancel + promotion, read models). No UI code. Every function takes the DB handle first and an optional `now`, so tests can pass a temp DB and control time.
- `lib/db.ts`: opens SQLite (WAL, foreign keys, `busy_timeout`) and applies `db/schema.sql`.
- `db/schema.sql`: tables, partial unique indexes for "one active signup per email per event" and "one person per seat", and an index for FIFO reads.
- `lib/seats.ts`: seat labels (A1, A2, … in rows of 10), safe to use in client components.
- `lib/live.ts`: in-process pub/sub for live updates and the hold expiry timer. `app/api/live/route.ts` streams it to browsers as Server-Sent Events.
- `app/actions.ts`: thin server actions. They read the form, call `lib/booking.ts`, and redirect or return the error.
- `scripts/init-db.mjs`: schema + seed, used by `predev` and `reset`.

## Assumptions

- **No login.** The organizer area is open to anyone who knows the URL. This is a known gap, accepted for the demo (see "Not done").
- **Local, single server.** One Node process and one SQLite file. Dates are displayed in the server's timezone, which is the same machine as the browser in this setup. The create form converts the `datetime-local` value to an ISO time in the browser, so the stored instant is correct.
- **Signup time decides waitlist order.** FIFO by `created_at`, ties broken by `id`. Position is computed when read, never stored.
- **Email is not verified.** It is trimmed and lowercased for uniqueness, and checked with a simple format rule. Anyone can sign up with any address; only the private link proves ownership of a signup.
- **Cancelling is final.** Cancelling and signing up again with the same email is allowed, but the person goes to the back of the queue.
- **No changes after start.** Once an event has started, signups and cancellations are refused.
- **Events cannot be edited or deleted** in this version.
- The duplicate-email message does not say whether the existing signup is confirmed or waitlisted, so an email alone does not reveal someone's status.
- **Seats are numbered and picked like at a cinema** (rows of 10: A1…A10, B1…). Capacity is capped at 500 so the map stays usable. This deliberately changes the brief's "room left → confirmed" into "room left → pick a seat → held → pay → confirmed" (see Extra feature for why).
- **Promotion keeps the brief's rule:** when a seat frees up and people are waiting, the first person on the waitlist automatically gets a hold on that exact seat. A freed seat only goes back on the map for anyone when nobody is waiting.

## Key decisions and trade-offs

- **No overselling, two independent guards.**
  1. *Transactions:* signup, checkout and cancel+promotion each run in one `BEGIN IMMEDIATE` transaction, which takes SQLite's write lock *before* reading which seats are free. A second writer waits (`busy_timeout`) instead of reading a stale state.
  2. *Database constraint:* a partial unique index on `(event_id, seat) WHERE status IN ('held', 'confirmed')` makes a double-booked seat impossible, whatever the code does. Seat numbers are limited to `1..capacity`, so capacity cannot be exceeded either.

  I checked this by breaking it on purpose against the concurrency test (6 threads, 30 people, 3 free seats): with plain deferred `BEGIN`, it fails with `database is locked`; with no transaction, the unique index alone still holds and the test passes; with neither the transaction nor the index, 8 people got the 3 seats. Trade-off: all writes are serialized, which is fine for one SQLite file; Postgres would use the same unique index plus row locks.
- **Cancel + promote are atomic.** The cancelled row and the promoted row change in the same transaction. If anything throws, neither happens. Cancelling a *waitlisted* person frees no seat, so nobody is promoted.
- **Waitlist position is computed, not stored.** No renumbering on cancel, so positions cannot drift out of sync. Cost: a `COUNT(*)` per lookup, which is cheap with the `(event_id, status, created_at, id)` index.
- **Duplicates and seat conflicts are checked twice.** `lib/booking.ts` checks first, to return a friendly message ("That seat was just taken…"). Partial unique indexes on `(event_id, email_norm)` and `(event_id, seat)` for active rows are the backstop in the database.
- **Private link authorization.** A 32-byte random token is created on signup and returned once; only its SHA-256 hash is stored. Status and cancel both require the token. Knowing someone's email is not enough. The status page sets a `no-referrer` referrer policy (meta tag) and `noindex`, because the URL contains the token. Trade-off: if someone loses the link they cannot recover it (no email sending in this version).
- **Result screen = status page.** After signup the server redirects to `/r/<token>?new=1`, which shows one outcome headline and a highlighted "Keep this link" box. One page to build and test, and the user lands on the URL they must keep.
- **Public vs organizer data are separate functions.** `getEventPublic` never selects email, so the public page cannot leak it by accident. A test checks this. `getEventOrganizer` includes emails.
- **Live updates with Server-Sent Events.** Every page (event list, event page, status page, organizer pages) opens an `EventSource` to `/api/live`. After a write commits, `lib/booking.ts` announces "event X changed"; `lib/live.ts` pushes a bare `change` ping to that event's subscribers, and the page re-renders through its normal server path (`router.refresh()`). Pings carry no data, so the private status page never leaks anything to other listeners. Why SSE and not polling: with seat holds, every second of delay is taken from the person holding the seat (measured: a promotion reaches the open page in the same second). Why not websockets: updates only flow server → browser, and SSE is plain HTTP with built-in reconnect, no extra dependency. Trade-offs: the pub/sub is in-process memory, so it works for one server process; several instances would need Redis pub/sub or Postgres `LISTEN/NOTIFY`. Each open tab holds one connection (browsers allow about 6 per host over HTTP/1.1). If the stream drops, the page falls back to a 10 s poll and refreshes once when it reconnects.
- **Seat hold expiry** lives in the same module and transactions as everything else, with an on-time timer on top (details in [Extra feature](#extra-feature-seat-selection-with-a-timed-hold--mock-checkout)).
- **Results, not exceptions.** Booking functions return `{ ok: true, ... }` or `{ ok: false, error, message, fieldErrors }`, so each UI screen maps cleanly to exactly one outcome.
- **No extra dependencies.** Plain CSS, no ORM, no validation library, no TS runner (the seed script is plain `.mjs`).

## Tests

`tests/booking.test.ts` and `tests/live.test.ts` run against `lib/booking.ts` (and `lib/live.ts`) with a fresh temporary SQLite file per test.

| Test | Why it was chosen |
| --- | --- |
| Concurrent signups for the last seats never exceed capacity | The most important invariant and the easiest to get wrong. It uses 6 worker threads, each with **its own** DB connection, released together at a barrier; 30 people all aim at the same 3 free seats. It checks that exactly 3 get a hold, every seat has exactly one person, losers only get "seat taken" or the waitlist, and positions are 1..N. A single connection would run signups one by one and prove nothing. |
| Seat selection: one person per seat; an expired hold frees the seat when nobody waits | The seat map's promise: a held or sold seat cannot be picked, the public map shows states without names, and a released seat really becomes pickable again. |
| Full event → next signup is waitlisted with the correct position | Covers the boundary between the last confirmed seat and the first waitlist spot, and that the position the user sees is right. |
| Cancel promotes the first waitlisted person in FIFO order; positions update | Checks the promotion rule, the `id` tie-break for equal timestamps, that positions shift without being stored, and that cancelling a waitlisted person promotes nobody. |
| Duplicate email is rejected | Uniqueness must survive case and whitespace differences (`" ANN@Example.COM "`), and must not create a second row. |
| Cancel with a wrong token fails | Authorization: a guessed or empty token changes nothing. Also checks that the raw token is not stored and that a double cancel is rejected. |
| Extra feature: an expired hold is released to the next waitlisted person in FIFO order | Checks the lazy expiry: nothing changes 1 ms before expiry; at expiry a plain *read* releases the hold, the first waitlisted person (not the second) gets a fresh hold, positions shift, the expired person can no longer check out, and the promoted person can. |
| Extra feature: expiry runs before a new signup; unknown payment method rejected | A seat freed by an expired hold must go to the waitlist, not to a newcomer who happens to sign up first. Checkout accepts only the known mock methods, and only once. |
| Extra: validation, past event, re-signup after cancel, no emails in public view | Cheap tests for the server-side rules and the privacy rule. |
| Real-time (`tests/live.test.ts`): changes are announced only after a commit; the expiry timer promotes on time with no page reads | Live pages refresh on these announcements, so a missed one means a stale screen and a spurious one means wasted refreshes. The timer test uses fake timers: nothing happens before expiry, then the next person is promoted and subscribers are pushed, without any read triggering the lazy path. Disabling the timer makes it fail. |

## Extra feature: seat selection with a timed hold + mock checkout

**What it does.** It works like booking a cinema seat:
- The event page shows a **seat map** with a colour legend: *free*, *your choice*, *held* (someone is paying, max 5 min), *sold*, and on your status page *your seat*. Only free seats can be clicked.
- Picking a seat **holds** it for 5 minutes (`SEATS_HOLD_SECONDS` to change it). On the status page the person picks a **mock payment method** (pay at the venue, bank transfer, card). Any choice succeeds at once and the seat is **sold** (`confirmed`). No real payment happens and no card or bank data is collected or stored; only the chosen method's name is saved.
- If they don't pay in time, the hold is **released**: the first person on the waitlist gets a hold on that exact seat, or, if nobody is waiting, the seat turns free on everyone's map, so a good seat is not blocked by someone who walked away.
- All maps update **live**: when someone takes the seat you were looking at, it turns amber and your selection is cleared with a message.
- Organizers see sold / held / waiting counts, a seat map with names on hover, and the payment method.

**Why this feature.** Capacity alone hides the question people actually ask: *which* seat do I get? Holding a seat while the person pays is how real ticketing works, and it fixes a weakness of plain automatic promotion: a promoted person may no longer want the seat or may never look, and the seat would sit unused while others wait. A deadline makes seats keep moving until someone actually commits. It also stresses the same correctness core as the brief (one transactional module, FIFO, no overselling, now per seat) and adds time-based state.

**What it changes in the brief.** The brief says "if there is room they are confirmed". Here, room left means *pick a seat → held → pay → confirmed*. This was a deliberate product decision (cinema-style booking), not an oversight; promotion from the waitlist still happens automatically, as the brief requires.

**How expiry works.** Two layers, both in the same transactional code:
1. *On time:* `lib/live.ts` keeps one in-process timer set for the earliest pending hold. When it fires, it calls `releaseExpiredHolds`: held rows past their expiry become `expired`, free seats go to the waitlist in FIFO order, and the change is pushed to open pages. Measured locally: hold ended 09:44:58.637, next person promoted 09:44:58.688, with no page of the expired person open.
2. *Always correct (lazy):* every read or write of an event first runs the same release inside `BEGIN IMMEDIATE`, so even if the timer is lost (server restart, dev hot reload), nobody can ever see or use an expired hold. Read paths check cheaply first and only take the write lock when something actually expired.

No separate worker process is needed; the timer lives in the web server process.

**Trade-offs and decisions.**
- *Timer + lazy check* instead of a job queue: no extra process, easy to test (pass `now`, or fake timers). The lazy check is the source of truth; the timer only makes it happen on time. With several server instances, each would run its own timer; that is still safe because the release runs in a transaction and is idempotent.
- *A promoted person's hold starts when the promotion is applied*, not when the previous hold technically ran out, so they always get the full window.
- *Expiry runs before signup*, so a freed seat goes to the waitlist first, never to a newcomer who jumps the queue.
- *Seats are counted as `held + confirmed`*: the capacity invariant, the unique seat index and the concurrency test cover both.
- *A promoted person gets the freed seat itself*, not a choice of seats: with one free seat there is nothing to choose, and it keeps promotion automatic as the brief asks.
- *Holds are not applied after an event starts* (no promotion into a started event, no checkout).
- Seeded attendees are already `confirmed` with a payment method, so the demo starts in a realistic state.

## Not done / next steps

- **Organizer authentication and ownership** (login, each organizer sees only their events). This is the biggest gap.
- **Email confirmation and link recovery:** verify the address and email the private link, so a lost link can be recovered.
- **Rate limiting / bot protection** on signup.
- Edit or delete events, change capacity (raising capacity should promote from the waitlist in the same transaction), close signups manually.
- Notify people when they are promoted (email), instead of relying on them having the page open. With holds this matters most: live updates only reach people who are looking, so someone who closed the tab can lose a promoted seat without knowing.
- Real payment (e.g. a payment provider's checkout with webhooks), refunds on cancel, and showing the price.
- Timezone per event, shown in the viewer's timezone.
- Pagination for very large lists; end-to-end browser tests (Playwright).
- For multi-instance deployment: move to Postgres and use row locks or a conditional insert instead of SQLite's single-writer lock.

## Time spent

About **1 h 06 min** of building, measured from project creation (09:06) to the final commit (10:12) on the same day, well within the 3-hour limit. That covers the brief's core, tests, README, the extra feature, the switch to live updates and the seat map. Reading the brief and writing the Part 1 answers came on top of that and were not timed.

## AI usage notes

I built this with Claude Code as a pair: I wrote a detailed working prompt (stack, correctness rules, tests, step-by-step plan, "stop after each step"), reviewed each step before committing, and made the product calls. A running log of assumptions, corrections and checks is in [NOTES-AI.md](NOTES-AI.md). The moments where I rejected or changed what the AI produced:

1. **It cited a requirement that wasn't in the brief, to justify polling.** When I asked whether the app was real-time, the AI said the brief allowed "simple polling, no websockets" and recommended keeping 5-second polling. I asked where the brief said that. It turned out the line came from my own working prompt, not from the MOVIQ brief, which says nothing about real-time. More importantly, polling was the wrong fit for timed seat holds: a promoted person would learn about their hold up to 5 seconds late (or never, in a background tab), and expiry only happened when someone loaded a page. I rejected it and had it build Server-Sent Events (pushed after each committed change) plus a server-side timer that releases each hold exactly when it expires. Measured afterwards: hold ended 09:44:58.637, next person promoted 09:44:58.688.

2. **I replaced its "match the brief literally" proposal with a different product model.** After I pointed it at the PDF, the AI noticed the brief says "if there is room they are confirmed" and proposed confirming direct signups immediately and using the hold only for people promoted from the waitlist. That would have passed the brief, but it is not how people book seats. I chose a cinema-style model instead: a seat map with a colour legend; you can only pick free seats; held seats (someone is paying) and sold seats are blocked; picking a seat holds it for 5 minutes; paying locks it; not paying releases it so a good seat goes back to others. I kept the brief's automatic promotion for the waitlist, and documented the deliberate change in "Extra feature".

3. **A "fact" in the README went stale, and I made it re-run the check instead of reusing the sentence.** Earlier, breaking the transaction on purpose made the concurrency test oversell (8 people, 3 seats), and the README said so. After the seat model added a unique `(event_id, seat)` index, I asked for the break-on-purpose checks to be run again. The result changed: without the transaction the unique index alone still prevents overselling, and only removing both oversells. The README now says exactly that, with two independent guards. In the same spirit, it once reported "13/13 tests" when the real count was 12; counts in this README come from actual runs.

**What I didn't trust and checked:**
- *The concurrency test itself.* A test that calls `signup()` in a loop on one SQLite connection runs everything one after another and proves nothing. I required real parallel writers (6 worker threads, each with its own connection, released at a barrier), then broke the code on purpose (no transaction, deferred `BEGIN`, no unique index) to confirm the test fails when it should.
- *The expiry timer test:* disabled the timer and confirmed the test fails.
- *"It works":* every UI step was clicked through in a real browser (two tabs racing for the same seat, a hold expiring, a waitlisted person promoted live, mock payment, organizer view) with the browser console checked for errors.
- *"It runs for the reviewer":* fresh `git clone` → install → seed → tests → production build, and the zip package started with one command on a clean folder.
- *Privacy:* a test asserts the public event data never contains an email, and the live-update stream sends bare "changed" pings with no data.
