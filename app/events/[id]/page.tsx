import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getEventPublic, holdDurationMs } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime, parseId } from "@/lib/format";
import { LiveRefresh } from "@/app/components/live-refresh";
import { SeatStats } from "@/app/components/seat-stats";
import { SignupForm } from "./signup-form";

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const id = parseId((await params).id);
  const data = id ? getEventPublic(getDb(), id) : null;
  if (!data) notFound();
  const { event, attendees, waitlist } = data;
  const isPast = event.starts_at <= Date.now();

  return (
    <>
      <LiveRefresh eventId={event.id} />
      <h1>{event.title}</h1>
      <p className="muted">{formatDateTime(event.starts_at)}</p>
      <SeatStats event={event} />

      <section className="card">
        {isPast ? (
          <p className="muted">This event has already started. Signups are closed.</p>
        ) : (
          <>
            <h2>{event.is_full ? "Join the waitlist" : "Sign up"}</h2>
            {!event.is_full && (
              <p className="muted">
                Your seat is held for {Math.round(holdDurationMs() / 60000) || "<1"} min while you choose how
                to pay (demo checkout, nothing is charged).
              </p>
            )}
            {event.is_full && (
              <p className="muted">
                This event is full. Join the waitlist: when a seat frees up, it is offered to the next
                person in line automatically.
              </p>
            )}
            <SignupForm eventId={event.id} isFull={event.is_full} />
          </>
        )}
      </section>

      <div className="columns">
        <section className="card">
          <h2>Attending ({attendees.length})</h2>
          {attendees.length === 0 ? (
            <p className="muted">Nobody yet. Be the first.</p>
          ) : (
            <ul className="people">
              {attendees.map((p) => (
                <li key={p.id}>
                  {p.name}
                  {p.status === "held" && <span className="tag">seat held</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <h2>Waitlist ({waitlist.length})</h2>
          {waitlist.length === 0 ? (
            <p className="muted">No one is waiting.</p>
          ) : (
            <ol className="people">
              {waitlist.map((p) => (
                <li key={p.id}>
                  <span className="pos">#{p.position}</span> {p.name}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </>
  );
}
