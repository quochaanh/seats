import Link from "next/link";
import { connection } from "next/server";
import { listEvents } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { LiveRefresh } from "@/app/components/live-refresh";
import { SeatBadge } from "@/app/components/seat-stats";
import { CreateEventForm } from "./create-event-form";

export default async function OrganizerPage() {
  await connection();
  const now = Date.now();
  const events = listEvents(getDb());

  return (
    <>
      <LiveRefresh />
      <p className="alert alert-warn">Demo only: the organizer area has no login. Anyone can open it.</p>
      <h1>Organizer</h1>

      <section className="card">
        <h2>Events</h2>
        {events.length === 0 ? (
          <p className="muted">No events yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Starts</th>
                  <th className="num">Taken</th>
                  <th className="num">Confirmed</th>
                  <th className="num">Held</th>
                  <th className="num">Waiting</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className={e.starts_at <= now ? "past" : undefined}>
                    <td>
                      <Link href={`/organizer/events/${e.id}`}>{e.title}</Link>
                    </td>
                    <td>
                      {formatDateTime(e.starts_at)}
                      {e.starts_at <= now && <span className="muted small"> (started)</span>}
                    </td>
                    <td className="num">
                      {e.taken_count} / {e.capacity}
                    </td>
                    <td className="num">{e.confirmed_count}</td>
                    <td className="num">{e.held_count}</td>
                    <td className="num">{e.waitlist_count}</td>
                    <td>
                      <SeatBadge event={e} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Create event</h2>
        <CreateEventForm />
      </section>
    </>
  );
}
