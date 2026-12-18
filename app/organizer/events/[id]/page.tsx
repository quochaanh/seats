import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getEventOrganizer, type OrganizerAttendee } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime, parseId } from "@/lib/format";
import { AutoRefresh } from "@/app/components/auto-refresh";
import { SeatStats } from "@/app/components/seat-stats";

function PeopleTable({ rows, withPosition }: { rows: (OrganizerAttendee & { position?: number })[]; withPosition?: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {withPosition && <th className="num">#</th>}
            <th>Name</th>
            <th>Email</th>
            <th>Signed up</th>
            {!withPosition && <th>Note</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              {withPosition && <td className="num">{r.position}</td>}
              <td>{r.name}</td>
              <td>{r.email}</td>
              <td>{formatDateTime(r.created_at)}</td>
              {!withPosition && (
                <td className="muted small">
                  {r.promoted_at ? `Promoted from waitlist ${formatDateTime(r.promoted_at)}` : ""}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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
  const { event, confirmed, waitlist } = data;
  const created = (await searchParams).created === "1";

  return (
    <>
      <AutoRefresh />
      <p>
        <Link href="/organizer">← All events</Link>
      </p>
      {created && <p className="alert alert-ok">Event created.</p>}
      <h1>{event.title}</h1>
      <p className="muted">
        {formatDateTime(event.starts_at)} · <Link href={`/events/${event.id}`}>Public page</Link>
      </p>
      <SeatStats event={event} />

      <section className="card">
        <h2>Confirmed ({confirmed.length})</h2>
        {confirmed.length === 0 ? <p className="muted">No one yet.</p> : <PeopleTable rows={confirmed} />}
      </section>
      <section className="card">
        <h2>Waitlist ({waitlist.length})</h2>
        {waitlist.length === 0 ? (
          <p className="muted">No one is waiting.</p>
        ) : (
          <PeopleTable rows={waitlist} withPosition />
        )}
      </section>
    </>
  );
}
