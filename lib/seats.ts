// Seat numbering shared by the UI. Pure functions only (safe in client components).
// Seats are numbered 1..capacity and laid out in rows of SEATS_PER_ROW:
// 1..10 -> A1..A10, 11..20 -> B1..B10, ... after Z comes AA, AB, ...
export const SEATS_PER_ROW = 10;

export function rowName(rowIndex: number): string {
  let n = rowIndex;
  let name = "";
  do {
    name = String.fromCharCode(65 + (n % 26)) + name;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return name;
}

/** Human-readable hold duration, e.g. "5 min" or "30 s". */
export function durationLabel(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`;
}

export function seatLabel(seat: number): string {
  return `${rowName(Math.floor((seat - 1) / SEATS_PER_ROW))}${((seat - 1) % SEATS_PER_ROW) + 1}`;
}
