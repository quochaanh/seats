"use client";

import { useActionState, useState } from "react";
import { cancelAction, type FormState } from "@/app/actions";

/** Two-step cancel (no browser confirm dialog). */
export function CancelButton({ token }: { token: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(cancelAction, undefined);
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <button type="button" className="btn btn-danger-outline" onClick={() => setAsking(true)}>
        Cancel my spot
      </button>
    );
  }

  return (
    <form action={action} className="confirm-row">
      {state?.error && (
        <p className="alert alert-error" role="alert">
          {state.error}
        </p>
      )}
      <input type="hidden" name="token" value={token} />
      <span>Are you sure? This cannot be undone.</span>
      <button type="submit" className="btn btn-danger" disabled={pending}>
        {pending ? "Cancelling…" : "Yes, cancel"}
      </button>
      <button type="button" className="btn btn-secondary" onClick={() => setAsking(false)} disabled={pending}>
        Keep my spot
      </button>
    </form>
  );
}
