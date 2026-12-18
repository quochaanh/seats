"use client";

import { useActionState, useEffect, useState } from "react";
import { createEventAction, type FormState } from "@/app/actions";

// <input type="datetime-local"> has no timezone. Convert it to an ISO string in the
// browser (which knows the user's timezone) and send that to the server.
function toIso(local: string): string {
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

function localNow(): string {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

export function CreateEventForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createEventAction, undefined);
  const [local, setLocal] = useState(state?.values?.startsAtLocal ?? "");
  const [min, setMin] = useState<string | undefined>(undefined);
  const fe = state?.fieldErrors ?? {};

  useEffect(() => setMin(localNow()), []);
  useEffect(() => {
    if (state?.values?.startsAtLocal !== undefined) setLocal(state.values.startsAtLocal);
  }, [state]);

  return (
    <form action={action} className="form" noValidate>
      {state?.error && (
        <p className="alert alert-error" role="alert">
          {state.error}
        </p>
      )}
      <label>
        Title
        <input name="title" defaultValue={state?.values?.title} required maxLength={200} />
        {fe.title && <span className="field-error">{fe.title}</span>}
      </label>
      <div className="form-row">
        <label>
          Date and time
          <input
            type="datetime-local"
            name="startsAtLocal"
            value={local}
            min={min}
            onChange={(e) => setLocal(e.target.value)}
            required
          />
          {fe.startsAt && <span className="field-error">{fe.startsAt}</span>}
        </label>
        <input type="hidden" name="startsAt" value={toIso(local)} />
        <label>
          Capacity
          <input
            name="capacity"
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            defaultValue={state?.values?.capacity}
            required
          />
          {fe.capacity && <span className="field-error">{fe.capacity}</span>}
        </label>
      </div>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Creating…" : "Create event"}
      </button>
    </form>
  );
}
