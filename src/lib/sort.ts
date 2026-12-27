import type { TreeRow } from "./store";

/**
 * The orders the list can be in. A row always stays under the row above it:
 * a sort orders the rows that sit beside each other, at every depth, and the
 * list's three sections are filled from the result. "placed" is the order the
 * threads put the rows in, which is what an unsorted list shows.
 */

export type SortName = "placed" | "updated" | "stale" | "newest" | "oldest" | "title" | "title-z" | "you";

export const SORTS: { name: SortName; label: string }[] = [
  { name: "placed", label: "Default order" },
  { name: "updated", label: "Last updated" },
  { name: "stale", label: "Longest untouched" },
  { name: "newest", label: "Newest" },
  { name: "oldest", label: "Oldest" },
  { name: "title", label: "Title, A to Z" },
  { name: "title-z", label: "Title, Z to A" },
  { name: "you", label: "Most on you" },
];

export const isSortName = (value: string | undefined): value is SortName => SORTS.some((sort) => sort.name === value);

/** The time a row shows beside it: when it was made in an order by that, and otherwise when it last changed. */
export const timeShown = (row: Pick<TreeRow, "createdAt" | "updatedAt">, sort: SortName) =>
  sort === "newest" || sort === "oldest" ? row.createdAt : row.updatedAt;

type Node = { row: TreeRow; under: Node[]; updated: string; onYou: number };

const byWords = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const ORDER: Record<Exclude<SortName, "placed">, (a: Node, b: Node) => number> = {
  // A change anywhere under a row counts as a change to it, so a row with live work under it does not sink.
  updated: (a, b) => byText(b.updated, a.updated),
  stale: (a, b) => byText(a.updated, b.updated),
  newest: (a, b) => byText(b.row.createdAt, a.row.createdAt),
  oldest: (a, b) => byText(a.row.createdAt, b.row.createdAt),
  title: (a, b) => byWords.compare(a.row.title, b.row.title),
  "title-z": (a, b) => byWords.compare(b.row.title, a.row.title),
  you: (a, b) => b.onYou - a.onYou,
};

/**
 * `rows` as listRows gives them, every parent followed by the rows under it, in the order asked for.
 * Rows that tie keep the order they came in. `onYou` is how many things a row has on the owner.
 */
export function sortRows(rows: TreeRow[], sort: SortName, onYou: (row: TreeRow) => number): TreeRow[] {
  if (sort === "placed") return rows;
  const top: Node[] = [];
  const path: Node[] = []; // the open row at each depth above the one being read
  for (const row of rows) {
    const node: Node = { row, under: [], updated: row.updatedAt, onYou: onYou(row) };
    path.length = Math.min(path.length, row.depth);
    (path.at(-1)?.under ?? top).push(node);
    for (const above of path) {
      if (node.updated > above.updated) above.updated = node.updated;
      above.onYou += node.onYou;
    }
    path.push(node);
  }
  const compare = ORDER[sort];
  const out: TreeRow[] = [];
  const walk = (nodes: Node[]) => {
    for (const node of [...nodes].sort(compare)) {
      out.push(node.row);
      walk(node.under);
    }
  };
  walk(top);
  return out;
}
