# Seats: event signup with capacity and waitlist

Organizers create events with limited capacity. Attendees sign up with name + email. When an event is full, new signups join a waitlist. When someone cancels, the first person on the waitlist is promoted automatically.

Stack: Next.js (App Router) + TypeScript, SQLite via better-sqlite3, Vitest. Plain CSS. Runs locally only.

Part 1 answers: see [ANSWERS.md](ANSWERS.md).

## How to run

Requires Node.js **22.18 or newer** (developed on Node 24).

```bash
npm install
npm run dev        # http://localhost:3000
```

`npm run dev` first runs `predev`, which creates `data/seats.db` with the schema and seed data **only if the file does not exist yet**. The terminal prints a private status link (`/r/...`) for every seeded attendee, so you can open their status pages.

| Command | What it does |
| --- | --- |
| `npm run dev` | Create DB + seed if missing, then start the dev server |
| `npm run reset` | Delete the DB and recreate schema + seed data |
| `npm test` | Run the Vitest suite against `lib/booking.ts` (fresh temp DB per test) |
| `npm run typecheck` | `tsc --noEmit` |

Seed data (dates are relative to when you seed):

- **Intro to TypeScript workshop**: capacity 20, 3 confirmed (seats left)
- **Rooftop networking night**: capacity 3, 3 confirmed + 2 on the waitlist (full)
- **Product design critique**: capacity 2, 1 confirmed (one seat left, to try the "last seat" path by hand)

### Quick demo path

1. Open **Product design critique** and sign up: you get "You're confirmed" and your private link.
2. Sign up again with the same email in different case: you get a clear duplicate error.
3. Sign up with a new email: "Event is full: you're #1 on the waitlist".
4. In another tab, open the first person's private link and cancel. The waitlisted person's page switches to "You're confirmed" within about 5 seconds.
5. Open **/organizer** to see counts, emails and signup times, and to create an event.

## Pages

| Route | Who | Shows |
| --- | --- | --- |
| `/` | Public | Upcoming events with "Full" / "N seats left" and number waiting |
| `/events/[id]` | Public | Title, date/time, "X / Y seats taken", seats left, Full badge, number waiting, attendee names, waitlist in order, signup form |
| `/r/[token]` | Token holder | Signup result and personal status (confirmed / waitlisted #N / cancelled), private link, Cancel. Polls every 5 s |
| `/organizer` | Organizer (no login) | All events with confirmed / capacity and waiting; create event |
| `/organizer/events/[id]` | Organizer (no login) | Confirmed list and waitlist with emails and signup times; who was promoted and when |

## Where the logic lives

- `lib/booking.ts`: **all** booking rules (validation, signup, waitlist position, cancel + promotion, read models). No UI code. Every function takes the DB handle first and an optional `now`, so tests can pass a temp DB and control time.
- `lib/db.ts`: opens SQLite (WAL, foreign keys, `busy_timeout`) and applies `db/schema.sql`.
- `db/schema.sql`: tables, a partial unique index for "one active signup per email per event", and an index for FIFO reads.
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

## Key decisions and trade-offs

- **Capacity under concurrency: `BEGIN IMMEDIATE` + `busy_timeout`.** Signup and cancel+promotion each run in one transaction that takes SQLite's write lock *before* reading the seat count. A second writer waits instead of reading a stale count, so "count seats" and "insert confirmed" can never interleave. I checked this by breaking it on purpose: with no transaction, the concurrency test confirmed 8 people for 3 seats; with a plain deferred `BEGIN` it failed with `database is locked`. Trade-off: all writes are serialized. That is fine for one SQLite file, but this would need row locks or a conditional update in Postgres at scale.
- **Cancel + promote are atomic.** The cancelled row and the promoted row change in the same transaction. If anything throws, neither happens. Cancelling a *waitlisted* person frees no seat, so nobody is promoted.
- **Waitlist position is computed, not stored.** No renumbering on cancel, so positions cannot drift out of sync. Cost: a `COUNT(*)` per lookup, which is cheap with the `(event_id, status, created_at, id)` index.
- **Duplicates are checked twice.** `lib/booking.ts` checks first, to return a friendly message. A partial unique index `(event_id, email_norm) WHERE status <> 'cancelled'` is the backstop in the database.
- **Private link authorization.** A 32-byte random token is created on signup and returned once; only its SHA-256 hash is stored. Status and cancel both require the token. Knowing someone's email is not enough. The status page sets a `no-referrer` referrer policy (meta tag) and `noindex`, because the URL contains the token. Trade-off: if someone loses the link they cannot recover it (no email sending in this version).
- **Result screen = status page.** After signup the server redirects to `/r/<token>?new=1`, which shows one outcome headline and a highlighted "Keep this link" box. One page to build and test, and the user lands on the URL they must keep.
- **Public vs organizer data are separate functions.** `getEventPublic` never selects email, so the public page cannot leak it by accident. A test checks this. `getEventOrganizer` includes emails.
- **Polling, not websockets.** `router.refresh()` every 5 s while the tab is visible, on the status page and the event pages. Simple, and good enough at this scale.
- **Results, not exceptions.** Booking functions return `{ ok: true, ... }` or `{ ok: false, error, message, fieldErrors }`, so each UI screen maps cleanly to exactly one outcome.
- **No extra dependencies.** Plain CSS, no ORM, no validation library, no TS runner (the seed script is plain `.mjs`).

## Tests

`tests/booking.test.ts` runs against `lib/booking.ts` with a fresh temporary SQLite file per test.

| Test | Why it was chosen |
| --- | --- |
| Concurrent signups for the last seats never exceed capacity | The most important invariant and the easiest to get wrong. It uses 6 worker threads, each with **its own** DB connection, released together at a barrier (30 people, 3 seats). A single connection would run signups one by one and prove nothing. Breaking the transaction on purpose makes this test fail. |
| Full event → next signup is waitlisted with the correct position | Covers the boundary between the last confirmed seat and the first waitlist spot, and that the position the user sees is right. |
| Cancel promotes the first waitlisted person in FIFO order; positions update | Checks the promotion rule, the `id` tie-break for equal timestamps, that positions shift without being stored, and that cancelling a waitlisted person promotes nobody. |
| Duplicate email is rejected | Uniqueness must survive case and whitespace differences (`" ANN@Example.COM "`), and must not create a second row. |
| Cancel with a wrong token fails | Authorization: a guessed or empty token changes nothing. Also checks that the raw token is not stored and that a double cancel is rejected. |
| Extra: validation, past event, re-signup after cancel, no emails in public view | Cheap tests for the server-side rules and the privacy rule. |

## Not done / next steps

- **Organizer authentication and ownership** (login, each organizer sees only their events). This is the biggest gap.
- **Email confirmation and link recovery:** verify the address and email the private link, so a lost link can be recovered.
- **Rate limiting / bot protection** on signup.
- Edit or delete events, change capacity (raising capacity should promote from the waitlist in the same transaction), close signups manually.
- Notify people when they are promoted (email), instead of relying on them checking the page.
- Timezone per event, shown in the viewer's timezone.
- Pagination for very large lists; end-to-end browser tests (Playwright).
- For multi-instance deployment: move to Postgres and use row locks or a conditional insert instead of SQLite's single-writer lock.

## Time spent

_To be filled in by the author._

## AI usage notes

_To be filled in by the author._
