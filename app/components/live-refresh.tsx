"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Re-renders the current server page as soon as the server says something changed
 * (Server-Sent Events from /api/live). Pass `eventId` to listen to one event only.
 * Safety net: while the stream is down, fall back to a slow poll; after it
 * reconnects, refresh once to pick up anything missed.
 */
export function LiveRefresh({ eventId, fallbackPollMs = 10_000 }: { eventId?: number; fallbackPollMs?: number }) {
  const router = useRouter();

  useEffect(() => {
    const es = new EventSource(eventId ? `/api/live?event=${eventId}` : "/api/live");
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let wasDown = false;
    const refresh = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => router.refresh(), 100); // coalesce bursts of changes
    };

    es.onmessage = refresh;
    es.onerror = () => {
      wasDown = true;
    };
    es.onopen = () => {
      if (wasDown) refresh();
      wasDown = false;
    };
    const poll = setInterval(() => {
      if (es.readyState !== EventSource.OPEN && document.visibilityState === "visible") router.refresh();
    }, fallbackPollMs);

    return () => {
      es.close();
      clearInterval(poll);
      clearTimeout(debounce);
    };
  }, [eventId, fallbackPollMs, router]);

  return null;
}
