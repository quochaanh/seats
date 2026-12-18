import Link from "next/link";
import { connection } from "next/server";
import { listEvents } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { LiveRefresh } from "./components/live-refresh";
import { SeatBadge } from "./components/seat-stats";

export default async function Home() {
  await connection();
  const events = listEvents(getDb(), { upcomingOnly: true });

  return (
    <>
      <LiveRefresh />
      <h1>Upcoming events</h1>
      {events.length === 0 ? (
        <p className="muted">
          No upcoming events. <Link href="/organizer">Create one</Link>.
        </p>
      ) : (
        <ul className="event-list">
          {events.map((e) => (
            <li key={e.id}>
              <Link href={`/events/${e.id}`} className="card event-card">
                <div>
                  <h2>{e.title}</h2>
                  <p className="muted">{formatDateTime(e.starts_at)}</p>
                </div>
                <div className="event-card-side">
                  <SeatBadge event={e} />
                  <span className="muted small">
                    {e.confirmed_count} / {e.capacity} taken
                    {e.waitlist_count > 0 && ` · ${e.waitlist_count} waiting`}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
