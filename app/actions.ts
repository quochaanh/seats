"use server";

// Thin adapters between HTML forms and lib/booking.ts. All rules live in the module;
// these only read FormData, call it, and decide where to go next.
import { redirect } from "next/navigation";
import { cancel, checkout, createEvent, signup } from "@/lib/booking";
import { getDb } from "@/lib/db";

export type FormState =
  | {
      error?: string;
      fieldErrors?: Record<string, string>;
      values?: Record<string, string>;
    }
  | undefined;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === "string" ? v : "";
}

export async function createEventAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const values = {
    title: str(fd, "title"),
    startsAt: str(fd, "startsAt"), // ISO string with timezone, filled in by the browser
    startsAtLocal: str(fd, "startsAtLocal"), // only to refill the form on error
    capacity: str(fd, "capacity"),
  };
  const r = createEvent(getDb(), {
    title: values.title,
    startsAt: values.startsAt,
    capacity: values.capacity,
  });
  if (!r.ok) return { error: r.message, fieldErrors: r.fieldErrors, values };
  redirect(`/organizer/events/${r.event.id}?created=1`);
}

export async function signupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const values = { name: str(fd, "name"), email: str(fd, "email") };
  const eventId = Number(str(fd, "eventId"));
  const r = signup(getDb(), eventId, { ...values, seat: str(fd, "seat") });
  if (!r.ok) return { error: r.message, fieldErrors: r.fieldErrors, values };
  // The private status page doubles as the result screen.
  redirect(`/r/${r.token}?new=1`);
}

export async function cancelAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const token = str(fd, "token");
  const r = cancel(getDb(), token);
  if (!r.ok) return { error: r.message };
  redirect(`/r/${token}`);
}

export async function checkoutAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const token = str(fd, "token");
  const r = checkout(getDb(), token, str(fd, "method"));
  if (!r.ok) return { error: r.message, fieldErrors: r.fieldErrors };
  redirect(`/r/${token}`);
}
