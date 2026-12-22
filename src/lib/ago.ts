const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `iso` was, short enough for a column: now, 5m, 3h, 2d, 4mo, 2y. */
export function ago(iso: string, now: number): string {
  const past = now - new Date(iso).getTime();
  if (past < MINUTE) return "now";
  if (past < HOUR) return `${Math.floor(past / MINUTE)}m`;
  if (past < DAY) return `${Math.floor(past / HOUR)}h`;
  if (past < 60 * DAY) return `${Math.floor(past / DAY)}d`;
  if (past < 365 * DAY) return `${Math.floor(past / (30 * DAY))}mo`;
  return `${Math.floor(past / (365 * DAY))}y`;
}
