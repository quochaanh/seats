import { getDb } from "@/lib/db";

// Placeholder for step 1: proves the app can read the seeded DB.
// The real event list comes in step 3.
export const dynamic = "force-dynamic";

export default function Home() {
  const { n } = getDb().prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number };
  return <p>{n} events in the database.</p>;
}
