"use client";

import { useActionState } from "react";
import { checkoutAction, type FormState } from "@/app/actions";

// Methods come from the server page as props: this client file must not import
// lib/booking.ts (it uses node:crypto and the DB types).
export function CheckoutForm({ token, methods }: { token: string; methods: [string, string][] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(checkoutAction, undefined);

  return (
    <form action={action} className="form">
      {state?.error && (
        <p className="alert alert-error" role="alert">
          {state.error}
        </p>
      )}
      <input type="hidden" name="token" value={token} />
      <fieldset className="methods">
        <legend>How will you pay?</legend>
        {methods.map(([value, label], i) => (
          <label key={value} className="method">
            <input type="radio" name="method" value={value} defaultChecked={i === 0} />
            {label}
          </label>
        ))}
      </fieldset>
      <p className="muted small">
        Demo checkout: nothing is charged and no card or bank details are collected. Any choice confirms
        your seat at once.
      </p>
      <button type="submit" className="btn" disabled={pending}>
        {pending ? "Paying…" : "Pay and confirm my seat"}
      </button>
    </form>
  );
}
