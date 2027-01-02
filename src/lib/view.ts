/** What the left side of the screen shows: every row, what is on the owner, every merge chain as one graph, or the docs of every row. */
export type Listed = "all" | "you" | "chains" | "docs";
const LISTED: unknown[] = ["you", "chains", "docs"] satisfies Listed[];

/** Where a row is on the screen. */
export const rowPath = (id: string) => `/r/${encodeURIComponent(id)}`;
/** Where a design doc is. This is also its address in a doc's text. */
export const docPath = (id: string) => `/d/${id}`;

/** Where what a search found is: a row, or a design doc. */
export const resultPath = ({ doc, row }: { doc?: true; row: { id: string } }) => (doc ? docPath : rowPath)(row.id);

/**
 * What the address says about the screen besides which row is open: which of the four the left side
 * shows, and what he is searching for. Every link and every form of the screen
 * carries it along, so opening a row or pressing a button leaves the list as it was.
 */
export type View = {
  list: Listed;
  /** The search as he typed it. Empty when there is none. */
  q: string;
};

export function viewParams({ list, q }: View): URLSearchParams {
  const params = new URLSearchParams();
  if (list !== "all") params.set("on", list);
  if (q) params.set("q", q);
  return params;
}

/** The view as the end of an address: "", or "?" and what it says. */
export function viewQuery(view: View): string {
  const params = viewParams(view);
  return params.size ? `?${params}` : "";
}

/** The view an address or a posted form gives. `get` reads one of its fields. */
export function viewFrom(get: (name: "on" | "q") => unknown): View {
  const [on, q] = [get("on"), get("q")];
  return { list: LISTED.includes(on) ? (on as Listed) : "all", q: typeof q === "string" ? q.trim() : "" };
}

/** The version an address asks for, or undefined when it asks for none. */
export const versionFrom = (v: unknown): number | undefined => (typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : undefined);

/** The id of the place in the open row that answers a search best. A result links to it. */
export const FOUND_ID = "found";

/** The longest search, in characters. */
export const MAX_QUERY = 200;
