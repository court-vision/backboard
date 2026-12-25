import { createHash } from "node:crypto";

import type { TreeRow } from "./store";

/**
 * After a tick in the list of what is on him, the page's address says which line it was, so the page
 * can say so and put that one back, whatever else is ticked off meanwhile. It has the row's id and a
 * short print of the line, since the line itself is no text for an address.
 */
export const tickedMark = (row: string, line: string): string => `${row}.${createHash("sha1").update(line).digest("base64url").slice(0, 12)}`;

export type JustTicked = { row: string; line: string };

/** The line a mark stands for, or null when it is not ticked off any more. */
export function justTicked(rows: Pick<TreeRow, "id" | "ticked">[], mark: string | undefined): JustTicked | null {
  const row = mark === undefined ? undefined : rows.find(({ id }) => id === mark.split(".")[0]);
  const entry = row?.ticked.find(({ line }) => tickedMark(row.id, line) === mark);
  return row && entry ? { row: row.id, line: entry.line } : null;
}
