/** What the left side of the screen shows: every row, what is on the owner, or every merge chain as one graph. */
export type Listed = "all" | "you" | "chains";

/**
 * What the address says about the screen besides which row is open: which of the three the left side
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
  return { list: on === "you" || on === "chains" ? on : "all", q: typeof q === "string" ? q.trim() : "" };
}

/** The id of the place in the open row that answers a search best. A result links to it. */
export const FOUND_ID = "found";

/** The longest search, in characters. */
export const MAX_QUERY = 200;
