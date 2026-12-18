import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getRegistrationByToken } from "@/lib/booking";
import { getDb } from "@/lib/db";
import { formatDateTime } from "@/lib/format";
import { AutoRefresh } from "@/app/components/auto-refresh";
import { CopyLink } from "@/app/components/copy-link";
import { CancelButton } from "./cancel-button";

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

  const { registration: reg, event, position } = view;
  const isPast = event.starts_at <= Date.now();
  const active = reg.status !== "cancelled";

  let headline: string;
  let tone: "ok" | "wait" | "off";
  if (reg.status === "confirmed") {
    headline = "You're confirmed";
    tone = "ok";
  } else if (reg.status === "waitlisted") {
    headline = justSignedUp
      ? `Event is full: you're #${position} on the waitlist`
      : `You're #${position} on the waitlist`;
    tone = "wait";
  } else {
    headline = "Your signup is cancelled";
    tone = "off";
  }

  return (
    <>
      {active && !isPast && <AutoRefresh />}

      <section className={`card result result-${tone}`}>
        <h1>{headline}</h1>
        <p>
          <Link href={`/events/${event.id}`}>{event.title}</Link> · {formatDateTime(event.starts_at)}
        </p>
        {reg.status === "confirmed" && reg.promoted_at && (
          <p className="alert alert-ok">
            A seat opened up and you were moved from the waitlist. Your seat is confirmed.
          </p>
        )}
        {reg.status === "waitlisted" && (
          <p className="muted">
            If someone cancels, the first person on the waitlist gets the seat automatically. This page
            updates by itself.
          </p>
        )}
        <p className="muted small">
          Signed up as {reg.name} ({reg.email})
        </p>
      </section>

      <section className={`card ${justSignedUp ? "keep-link-new" : ""}`}>
        <h2>Keep this link</h2>
        <p>
          This private link is the only way to check your status or cancel. Save it or bookmark this
          page. Anyone who has the link can cancel your spot, so don&apos;t share it.
        </p>
        <CopyLink path={`/r/${token}`} />
      </section>

      {active && !isPast && (
        <section className="card">
          <h2>Can&apos;t make it?</h2>
          <p className="muted">
            {reg.status === "confirmed"
              ? "Cancelling frees your seat for the next person on the waitlist."
              : "Cancelling removes you from the waitlist."}
          </p>
          <CancelButton token={token} />
        </section>
      )}
      {active && isPast && <p className="muted">This event has started, so it can no longer be cancelled.</p>}
    </>
  );
}
