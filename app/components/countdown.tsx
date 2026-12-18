"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** mm:ss until `until` (ms). When it reaches zero, refresh so the server applies the expiry. */
export function Countdown({ until }: { until: number }) {
  const router = useRouter();
  // Rendered only in the browser to avoid a server/client clock mismatch on hydration.
  const [left, setLeft] = useState<number | null>(null);

  useEffect(() => {
    let refreshed = false;
    const tick = () => {
      const ms = until - Date.now();
      setLeft(Math.max(0, ms));
      if (ms <= 0 && !refreshed) {
        refreshed = true;
        router.refresh();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [until, router]);

  if (left === null) return <span className="countdown">--:--</span>;
  const s = Math.ceil(left / 1000);
  return (
    <span className="countdown">
      {String(Math.floor(s / 60)).padStart(2, "0")}:{String(s % 60).padStart(2, "0")}
    </span>
  );
}
