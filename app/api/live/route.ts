// Server-Sent Events: pushes "change" pings so open pages re-render at once.
//   /api/live             -> any event changed (event lists, organizer overview)
//   /api/live?event=<id>  -> that event changed (event page, status page, organizer detail)
// Pings carry no data; pages re-fetch through their normal server rendering.
import { getDb } from "@/lib/db";
import { ALL_EVENTS, eventChannel, subscribe } from "@/lib/live";

const HEARTBEAT_MS = 25_000; // keeps proxies from closing an idle connection

export async function GET(req: Request) {
  getDb(); // make sure booking changes are wired to the live channels
  const ev = new URL(req.url).searchParams.get("event");
  const channel = ev && /^\d{1,9}$/.test(ev) ? eventChannel(Number(ev)) : ALL_EVENTS;
  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const unsubscribe = subscribe(channel, () => send("data: change\n\n"));
      const heartbeat = setInterval(() => send(": ping\n\n"), HEARTBEAT_MS);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      req.signal.addEventListener("abort", cleanup);
      send("retry: 3000\n\n"); // browser reconnect delay
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
