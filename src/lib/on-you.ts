import { PARTS, readAsk, type Part } from "./asks";
import type { Chain } from "./chain";
import { chainStatus } from "./chain-status";
import { isLater } from "./sections";
import type { TreeRow } from "./store";

/**
 * Everything that is on the owner, across all rows, as one list. It has two
 * sources: the lines threads put on him, each in the part its first word says
 * (asks.ts), and the merge chains that are his to start. Nobody writes a line
 * for a chain: where it stands is read off its steps each time, so a chain is
 * in the list from the moment it could go through until it is started.
 */

type Row = Pick<TreeRow, "id" | "title" | "status" | "onYou" | "ticked" | "updatedAt" | "createdAt" | "depth">;

/** What one row has in one part of the list. */
export type Entry<R extends Row = TreeRow> = {
  row: R;
  /** The row right above it. */
  under: R | null;
  /** The row's merge chain, when starting it is what is asked. */
  chain: Chain | null;
  /** The lines as the row has them, because a tick is about the whole line. */
  lines: string[];
};

export type OnYou<R extends Row = TreeRow> = {
  /** Every part, the empty ones too, in the order the screen shows them. */
  parts: { name: Part; entries: Entry<R>[]; count: number }[];
  /** The chains that are not started and could not go through now, or have a wait on them. They do not count yet. */
  notYet: { row: R; under: R | null; chain: Chain }[];
  count: number;
};

/**
 * Whether a row's merge chain is the owner's to start: "now" when it would go
 * through as things stand and nothing says to hold off, "not yet" when it is
 * waiting for its turn to be. A chain that runs or is done asks nothing (what
 * goes wrong in one that runs has a line of its own), and neither does the
 * chain of a row that is set aside for later.
 */
export function chainAsks(row: Pick<Row, "status">, chain: Chain | undefined, now: number): "now" | "not yet" | null {
  if (!chain || chain.startedAt !== null || isLater(row.status)) return null;
  const { state } = chainStatus(chain, () => "", now);
  return state === "done" ? null : state === "ready" ? "now" : "not yet";
}

/** How many things a row has on the owner: its lines, and its merge chain when that is his to start. */
export const countOnYou = (row: Pick<Row, "status" | "onYou">, chain: Chain | undefined, now: number): number =>
  row.onYou.length + (chainAsks(row, chain, now) === "now" ? 1 : 0);

/** `rows` as listRows gives them, in the order the list is in: every parent followed by the rows under it. */
export function onYouList<R extends Row>(rows: R[], chains: ReadonlyMap<string, Chain>, now: number): OnYou<R> {
  const parts = PARTS.map((name) => ({ name, entries: [] as Entry<R>[], count: 0 }));
  const notYet: OnYou<R>["notYet"] = [];
  const path: R[] = []; // the rows above the one being read
  for (const row of rows) {
    path.length = Math.min(path.length, row.depth);
    const under = path.at(-1) ?? null;
    path.push(row);
    const chain = chains.get(row.id);
    const asks = chainAsks(row, chain, now);
    if (chain && asks === "not yet") notYet.push({ row, under, chain });
    for (const part of parts) {
      const lines = row.onYou.filter((line) => (readAsk(line).kind ?? "unsorted") === part.name);
      const start = part.name === "press" && chain && asks === "now" ? chain : null;
      if (lines.length === 0 && !start) continue;
      part.entries.push({ row, under, chain: start, lines });
      part.count += lines.length + (start ? 1 : 0);
    }
  }
  return { parts, notYet, count: parts.reduce((sum, part) => sum + part.count, 0) };
}
