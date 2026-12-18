"use client";

import { useActionState } from "react";
import { signupAction, type FormState } from "@/app/actions";

export function SignupForm({ eventId, isFull }: { eventId: number; isFull: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(signupAction, undefined);
  const fe = state?.fieldErrors ?? {};

  return (
    <form action={action} className="form" noValidate>
      {state?.error && (
        <p className="alert alert-error" role="alert">
          {state.error}
        </p>
      )}
      <input type="hidden" name="eventId" value={eventId} />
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
      <p className="muted small">Your email is never shown on this page. Only your name is listed.</p>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Signing up…" : isFull ? "Join waitlist" : "Sign up"}
      </button>
    </form>
  );
}
