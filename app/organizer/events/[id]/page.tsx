import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getEventOrganizer, holdDurationMs, PAYMENT_METHODS, type OrganizerAttendee } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime, parseId } from "@/lib/format";
import { durationLabel, seatLabel } from "@/lib/seats";
import { LiveRefresh } from "@/app/components/live-refresh";
import { SeatMap } from "@/app/components/seat-map";
import { SeatStats } from "@/app/components/seat-stats";

function StatusCell({ r }: { r: OrganizerAttendee }) {
  if (r.status === "confirmed") {
    return (
      <>
        <span className="badge badge-open">Confirmed</span>
        <div className="muted small">
          {r.payment_method ? PAYMENT_METHODS[r.payment_method] : ""}
          {r.confirmed_at ? ` · ${formatDateTime(r.confirmed_at)}` : ""}
        </div>
      </>
    );
  }
  return (
    <>
      <span className="badge badge-wait">Held</span>
      {r.hold_expires_at && <div className="muted small">until {formatDateTime(r.hold_expires_at)}</div>}
    </>
  );
}

export default async function OrganizerEventPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  await connection();
  const id = parseId((await params).id);
  const data = id ? getEventOrganizer(getDb(), id) : null;
  if (!data) notFound();
  const { event, attendees, waitlist } = data;
  const created = (await searchParams).created === "1";

  return (
    <>
      <LiveRefresh eventId={event.id} />
      <p>
        <Link href="/organizer">← All events</Link>
      </p>
      {created && <p className="alert alert-ok">Event created.</p>}
      <h1>{event.title}</h1>
      <p className="muted">
        {formatDateTime(event.starts_at)} · <Link href={`/events/${event.id}`}>Public page</Link>
      </p>
      <SeatStats event={event} />
      <p className="muted small">
        {event.confirmed_count} confirmed · {event.held_count} held · {event.waitlist_count} waiting
      </p>

      <section className="card">
        <h2>Seat map</h2>
        <p className="muted small">Hover a seat to see who has it.</p>
        <SeatMap
          capacity={event.capacity}
          occupied={attendees.map((a) => ({ seat: a.seat!, state: a.status as "held" | "confirmed" }))}
          names={Object.fromEntries(attendees.map((a) => [a.seat!, `${a.name} (${a.email})`]))}
          holdLabel={durationLabel(holdDurationMs())}
        />
      </section>

      <section className="card">
        <h2>Seats ({attendees.length})</h2>
        {attendees.length === 0 ? (
          <p className="muted">No one yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Seat</th>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Signed up</th>
                  <th>Status / payment</th>
                </tr>
              </thead>
              <tbody>
                {attendees.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{seatLabel(r.seat!)}</strong>
                    </td>
                    <td>
                      {r.name}
                      {r.promoted_at && (
                        <div className="muted small">promoted {formatDateTime(r.promoted_at)}</div>
                      )}
                    </td>
                    <td>{r.email}</td>
                    <td>{formatDateTime(r.created_at)}</td>
                    <td>
                      <StatusCell r={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Waitlist ({waitlist.length})</h2>
        {waitlist.length === 0 ? (
          <p className="muted">No one is waiting.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th className="num">#</th>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Signed up</th>
                </tr>
              </thead>
              <tbody>
                {waitlist.map((r) => (
                  <tr key={r.id}>
                    <td className="num">{r.position}</td>
                    <td>{r.name}</td>
                    <td>{r.email}</td>
                    <td>{formatDateTime(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
