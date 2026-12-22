/**
 * What the address says about the screen besides which row is open: whether the list is narrowed to
 * what is on the owner, and what he is searching for. Every link and every form of the screen
 * carries it along, so opening a row or pressing a button leaves the list as it was.
 */
export type View = {
  /** Show only rows with something on the owner, and the rows above them. */
  onlyMine: boolean;
  /** The search as he typed it. Empty when there is none. */
  q: string;
};

export function viewParams({ onlyMine, q }: View): URLSearchParams {
  const params = new URLSearchParams();
  if (onlyMine) params.set("on", "you");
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
  const q = get("q");
  return { onlyMine: get("on") === "you", q: typeof q === "string" ? q.trim() : "" };
}

/** The id of the place in the open row that answers a search best. A result links to it. */
export const FOUND_ID = "found";

/** The longest search, in characters. */
export const MAX_QUERY = 200;
