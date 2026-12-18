"use client";

import { rowName, seatLabel, SEATS_PER_ROW } from "@/lib/seats";

export type SeatState = "held" | "confirmed";

type Props = {
  capacity: number;
  occupied: { seat: number; state: SeatState }[];
  /** The viewer's own seat (status page). */
  mine?: number | null;
  /** Selection mode (signup form). Only free seats are clickable. */
  selected?: number | null;
  onSelect?: (seat: number) => void;
  /** Organizer only: who sits where, shown as a tooltip. */
  names?: Record<number, string>;
  /** Hold duration for the legend, e.g. "5 min". */
  holdLabel: string;
};

const STATE_TEXT: Record<SeatState, string> = {
  held: "held, checkout in progress",
  confirmed: "sold",
};

export function SeatMap({ capacity, occupied, mine, selected, onSelect, names, holdLabel }: Props) {
  const stateOf = new Map(occupied.map((o) => [o.seat, o.state]));
  const rows: number[][] = [];
  for (let first = 1; first <= capacity; first += SEATS_PER_ROW) {
    rows.push(Array.from({ length: Math.min(SEATS_PER_ROW, capacity - first + 1) }, (_, i) => first + i));
  }

  return (
    <div className="seat-map">
      <div className="stage">Stage</div>
      <div className="seat-rows" role="group" aria-label="Seat map">
        {rows.map((row, r) => (
          <div className="seat-row" key={r}>
            <span className="row-name">{rowName(r)}</span>
            {row.map((seat) => {
              const state = stateOf.get(seat);
              const isMine = mine === seat;
              const isSelected = selected === seat;
              const kind = isMine ? "mine" : state ?? (isSelected ? "selected" : "free");
              const label = seatLabel(seat);
              const who = names?.[seat] ? ` · ${names[seat]}` : "";
              const text = isMine ? "your seat" : state ? STATE_TEXT[state] : isSelected ? "selected" : "free";
              const clickable = Boolean(onSelect) && !state;
              return (
                <button
                  key={seat}
                  type="button"
                  className={`seat seat-${kind}`}
                  disabled={!clickable}
                  onClick={clickable ? () => onSelect!(seat) : undefined}
                  title={`${label}: ${text}${who}`}
                  aria-label={`Seat ${label}, ${text}${who}`}
                  aria-pressed={onSelect ? isSelected : undefined}
                >
                  {(seat - 1) % SEATS_PER_ROW + 1}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <ul className="seat-legend">
        <li>
          <span className="seat seat-free" aria-hidden="true" /> Free
        </li>
        {onSelect && (
          <li>
            <span className="seat seat-selected" aria-hidden="true" /> Your choice
          </li>
        )}
        {mine != null && (
          <li>
            <span className="seat seat-mine" aria-hidden="true" /> Your seat
          </li>
        )}
        <li>
          <span className="seat seat-held" aria-hidden="true" /> Held (someone is paying, max {holdLabel})
        </li>
        <li>
          <span className="seat seat-confirmed" aria-hidden="true" /> Sold
        </li>
      </ul>
    </div>
  );
}
