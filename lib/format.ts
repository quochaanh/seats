// Dates are rendered on the server, in the server's timezone. For this local-only
// demo the server and browser are the same machine (documented assumption).
const fmt = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDateTime(ms: number): string {
  return fmt.format(new Date(ms));
}

/** Route params arrive as strings; only accept positive integers. */
export function parseId(raw: string): number | null {
  return /^\d{1,9}$/.test(raw) && Number(raw) > 0 ? Number(raw) : null;
}
