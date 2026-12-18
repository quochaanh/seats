"use client";

import { useActionState, useEffect, useState } from "react";
import { signupAction, type FormState } from "@/app/actions";
import { SeatMap, type SeatState } from "@/app/components/seat-map";
import { seatLabel } from "@/lib/seats";

type Props = {
  eventId: number;
  isFull: boolean;
  capacity: number;
  occupied: { seat: number; state: SeatState }[];
  holdLabel: string;
};

export function SignupForm({ eventId, isFull, capacity, occupied, holdLabel }: Props) {
  const [state, action, pending] = useActionState<FormState, FormData>(signupAction, undefined);
  const [selected, setSelected] = useState<number | null>(null);
  const [lostSeat, setLostSeat] = useState<number | null>(null);
  const fe = state?.fieldErrors ?? {};

  // Live updates may show that someone else grabbed the seat we were about to take.
  useEffect(() => {
    if (selected !== null && occupied.some((o) => o.seat === selected)) {
      setLostSeat(selected);
      setSelected(null);
    }
  }, [occupied, selected]);

  return (
    <form action={action} className="form form-wide" noValidate>
      {state?.error && (
        <p className="alert alert-error" role="alert">
          {state.error}
        </p>
      )}
      <input type="hidden" name="eventId" value={eventId} />

      {isFull && <SeatMap capacity={capacity} occupied={occupied} holdLabel={holdLabel} />}
      {!isFull && (
        <>
          <SeatMap
            capacity={capacity}
            occupied={occupied}
            selected={selected}
            holdLabel={holdLabel}
            onSelect={(seat) => {
              setSelected(seat);
              setLostSeat(null);
            }}
          />
          {lostSeat !== null && (
            <p className="alert alert-warn" role="status">
              Seat {seatLabel(lostSeat)} was just taken by someone else. Please pick another one.
            </p>
          )}
          <input type="hidden" name="seat" value={selected ?? ""} />
          <p className="selected-seat">
            {selected ? (
              <>
                Selected seat: <strong>{seatLabel(selected)}</strong>
              </>
            ) : (
              <span className="muted">Pick a free seat on the map.</span>
            )}
            {fe.seat && <span className="field-error"> {fe.seat}</span>}
          </p>
        </>
      )}

      <div className="form-row-2">
        <label>
          Name
          <input name="name" defaultValue={state?.values?.name} autoComplete="name" required />
          {fe.name && <span className="field-error">{fe.name}</span>}
        </label>
        <label>
          Email
          <input name="email" type="email" defaultValue={state?.values?.email} autoComplete="email" required />
          {fe.email && <span className="field-error">{fe.email}</span>}
        </label>
      </div>
      <p className="muted small">Your email is never shown on this page. Only your name is listed.</p>
      <button type="submit" className="btn" disabled={pending || (!isFull && selected === null)}>
        {pending ? "Saving…" : isFull ? "Join waitlist" : selected ? `Hold seat ${seatLabel(selected)}` : "Pick a seat first"}
      </button>
    </form>
  );
}
