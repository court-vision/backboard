import type { TreeRow } from "./store";

/**
 * The three sections of the list. Every top-level row sits in one of them,
 * with the rows under it:
 *
 * - Done: its status is the word Done, and so is that of every row under it.
 * - Later: its status is the word Later, and every row under it is for later
 *   or done.
 * - Live: everything else, whatever its status says: on the owner, being
 *   worked on, in review, waiting.
 *
 * The screen shows Live open and keeps Later and Done closed. A row is put in
 * a closed section only when nothing under it is live, so open work is never
 * out of sight because the row above it was set aside. Nothing else is read
 * into a status: it is still a word a thread set.
 */

export type SectionName = "live" | "later" | "done";

export type Section = {
  name: SectionName;
  /** The section's top-level rows, each followed by the rows under it. */
  rows: TreeRow[];
  /** How many things are on the owner across them, so an ask in a closed section still shows. */
  onYou: number;
};

/** The sections in the order the screen shows them. */
export const SECTION_ORDER: SectionName[] = ["live", "later", "done"];
export const SECTION_TITLE: Record<SectionName, string> = { live: "Live", later: "Later", done: "Done" };

const word = (status: string) => status.trim().toLowerCase();
export const isDone = (status: string): boolean => word(status) === "done";
export const isLater = (status: string): boolean => word(status) === "later";

/** Where a top-level row goes, given the rows under it at any depth. */
export function sectionOf(row: TreeRow, under: TreeRow[]): SectionName {
  if (isDone(row.status) && under.every((other) => isDone(other.status))) return "done";
  if (isLater(row.status) && under.every((other) => isLater(other.status) || isDone(other.status))) return "later";
  return "live";
}

/**
 * `rows` as listRows gives them: every parent followed by the rows under it.
 * Returns the sections that have rows, in the order the screen shows them.
 * `onYou` is how many things a row has on the owner.
 */
export function sectionRows(rows: TreeRow[], onYou: (row: TreeRow) => number): Section[] {
  // The list is depth first, so a top-level row's family is the run of rows up to the next top-level row.
  const families: TreeRow[][] = [];
  for (const row of rows) {
    if (row.depth === 0 || families.length === 0) families.push([row]);
    else families[families.length - 1].push(row);
  }
  const bySection = new Map<SectionName, TreeRow[]>();
  for (const [top, ...under] of families) {
    const name = sectionOf(top, under);
    bySection.set(name, [...(bySection.get(name) ?? []), top, ...under]);
  }
  return SECTION_ORDER.filter((name) => bySection.has(name)).map((name) => {
    const set = bySection.get(name)!;
    return { name, rows: set, onYou: set.reduce((sum, row) => sum + onYou(row), 0) };
  });
}
