import type { EventSummary } from "@/lib/booking";

export function SeatBadge({ event }: { event: EventSummary }) {
  if (event.is_full) return <span className="badge badge-full">Full</span>;
  return (
    <span className="badge badge-open">
      {event.seats_left} {event.seats_left === 1 ? "seat" : "seats"} left
    </span>
  );
}

export function SeatStats({ event }: { event: EventSummary }) {
  const pct = Math.min(100, Math.round((event.taken_count / event.capacity) * 100));
  return (
    <div className="stats">
      <div className="stats-row">
        <strong>
          {event.taken_count} / {event.capacity} seats taken
        </strong>
        <SeatBadge event={event} />
        {event.waitlist_count > 0 && <span className="badge badge-wait">{event.waitlist_count} waiting</span>}
        {event.held_count > 0 && (
          <span className="muted small">
            ({event.held_count} held, checkout pending)
          </span>
        )}
      </div>
      <div className="meter" aria-hidden="true">
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
