import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getRegistrationByToken, holdDurationMs, PAYMENT_METHODS } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { durationLabel, seatLabel } from "@/lib/seats";
import { LiveRefresh } from "@/app/components/live-refresh";
import { CopyLink } from "@/app/components/copy-link";
import { Countdown } from "@/app/components/countdown";
import { SeatMap } from "@/app/components/seat-map";
import { CancelButton } from "./cancel-button";
import { CheckoutForm } from "./checkout-form";

// The URL is a secret: keep it out of search engines and Referer headers.
export const metadata: Metadata = {
  title: "Your signup · Seats",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function StatusPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ new?: string }>;
}) {
  await connection();
  const { token } = await params;
  const justSignedUp = (await searchParams).new === "1";
  const view = getRegistrationByToken(getDb(), token);
  if (!view) notFound();

  const { registration: reg, event, position, occupied } = view;
  const hasSeat = (reg.status === "held" || reg.status === "confirmed") && reg.seat !== null;
  const isPast = event.starts_at <= Date.now();
  const active = reg.status === "held" || reg.status === "confirmed" || reg.status === "waitlisted";
  const promoted = reg.promoted_at !== null;

  let headline: string;
  let tone: "ok" | "wait" | "hold" | "off";
  switch (reg.status) {
    case "held":
      headline = promoted
        ? `A seat opened up: ${seatLabel(reg.seat!)} is held for you`
        : `Seat ${seatLabel(reg.seat!)} is held: pay to keep it`;
      tone = "hold";
      break;
    case "confirmed":
      headline = `You're confirmed: seat ${seatLabel(reg.seat!)}`;
      tone = "ok";
      break;
    case "waitlisted":
      headline = justSignedUp
        ? `Event is full: you're #${position} on the waitlist`
        : `You're #${position} on the waitlist`;
      tone = "wait";
      break;
    case "expired":
      headline = "Your seat hold expired";
      tone = "off";
      break;
    default:
      headline = "Your signup is cancelled";
      tone = "off";
  }

  return (
    <>
      {active && !isPast && <LiveRefresh eventId={event.id} />}

      <section className={`card result result-${tone}`}>
        <h1>{headline}</h1>
        <p>
          <Link href={`/events/${event.id}`}>{event.title}</Link> · {formatDateTime(event.starts_at)}
        </p>

        {reg.status === "held" && reg.hold_expires_at !== null && (
          <p className="hold-timer">
            Time left to pay: <Countdown until={reg.hold_expires_at} />
            <span className="muted small"> (until {formatDateTime(reg.hold_expires_at)})</span>
          </p>
        )}
        {reg.status === "held" && (
          <p className="muted">
            If you don&apos;t pay in time, the seat is released: it goes to the next person on the
            waitlist, or becomes free for anyone to pick.
          </p>
        )}
        {reg.status === "confirmed" && promoted && (
          <p className="alert alert-ok">You were moved up from the waitlist. Your seat is confirmed.</p>
        )}
        {reg.status === "confirmed" && reg.payment_method && (
          <p>
            Payment: <strong>{PAYMENT_METHODS[reg.payment_method]}</strong>{" "}
            <span className="muted small">(demo, nothing was charged)</span>
          </p>
        )}
        {reg.status === "waitlisted" && (
          <p className="muted">
            When a seat frees up, it is held for the first person on the waitlist, who then has a few
            minutes to pay. This page updates live.
          </p>
        )}
        {reg.status === "expired" && (
          <p>
            Payment wasn&apos;t completed in time, so seat {reg.seat ? seatLabel(reg.seat) : ""} was
            released.{" "}
            {!isPast && <Link href={`/events/${event.id}`}>Pick a seat again</Link>}
          </p>
        )}
        <p className="muted small">
          Signed up as {reg.name} ({reg.email})
        </p>
      </section>

      {hasSeat && (
        <section className="card">
          <h2>Your seat</h2>
          <SeatMap capacity={event.capacity} occupied={occupied} mine={reg.seat} holdLabel={durationLabel(holdDurationMs())} />
        </section>
      )}

      {reg.status === "held" && !isPast && (
        <section className="card">
          <h2>Pay to keep seat {seatLabel(reg.seat!)}</h2>
          <CheckoutForm token={token} methods={Object.entries(PAYMENT_METHODS)} />
        </section>
      )}

      <section className={`card ${justSignedUp ? "keep-link-new" : ""}`}>
        <h2>Keep this link</h2>
        <p>
          This private link is the only way to check your status, confirm or cancel. Save it or
          bookmark this page. Anyone who has the link can cancel your spot, so don&apos;t share it.
        </p>
        <CopyLink path={`/r/${token}`} />
      </section>

      {active && !isPast && (
        <section className="card">
          <h2>Can&apos;t make it?</h2>
          <p className="muted">
            {reg.status === "waitlisted"
              ? "Cancelling removes you from the waitlist."
              : "Cancelling frees your seat for the next person on the waitlist."}
          </p>
          <CancelButton token={token} />
        </section>
      )}
      {active && isPast && <p className="muted">This event has started, so it can no longer be changed.</p>}
    </>
  );
}
