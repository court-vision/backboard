import { PARTS, readAsk, type AskKind } from "./asks";
import { prName, type Chain } from "./chain";
import { chainStatus } from "./chain-status";
import type { HisStep } from "./plan";
import { isLater } from "./sections";
import type { TreeRow } from "./store";

/**
 * Everything that is on the owner, across all rows, as one list. Nothing is
 * stored for it: it is read off what is there each time. Its sources are the
 * open steps of the rows' plans that are his, each in the part its first word
 * says (asks.ts), and the merge chains. A chain is in the list from the moment
 * it could go through until it is started, and again when it has stopped at a
 * step that someone has to act on.
 */

type Row = Pick<TreeRow, "id" | "title" | "status" | "onYou" | "updatedAt" | "createdAt" | "depth">;

/** What one row has in one part of the list. */
export type Entry<R extends Row = TreeRow> = {
  row: R;
  /** The row right above it. */
  under: R | null;
  /** The row's merge chain, when starting it is what is asked. */
  chain: Chain | null;
  /** What holds up the row's merge chain, once it is started. */
  held: string[];
  steps: HisStep[];
};

export type OnYou<R extends Row = TreeRow> = {
  /** Every part, the empty ones too, in the order the screen shows them. */
  parts: { name: AskKind; entries: Entry<R>[]; count: number }[];
  /** The chains that are not started and could not go through now, or have a wait on them. They do not count yet. */
  notYet: { row: R; under: R | null; chain: Chain }[];
  count: number;
};

/**
 * Whether a row's merge chain is the owner's to start: "now" when it would go
 * through as things stand and nothing says to hold off, "not yet" when it is
 * waiting for its turn to be. A chain that runs or is done asks nothing (what
 * goes wrong in one that runs is in heldUp), and neither does the
 * chain of a row that is set aside for later.
 */
export function chainAsks(row: Pick<Row, "status">, chain: Chain | undefined, now: number): "now" | "not yet" | null {
  if (!chain || chain.startedAt !== null || isLater(row.status)) return null;
  const { state } = chainStatus(chain, () => "", now);
  return state === "done" ? null : state === "ready" ? "now" : "not yet";
}

/** What someone has to act on in a started chain, a line for each step. It goes on by itself once that is done. */
export function heldUp(chain: Chain | undefined): string[] {
  if (!chain?.startedAt) return [];
  return chain.steps.flatMap((step) => {
    const note = step.note ? ` ${step.note}` : "";
    if (step.state === "blocked") return [`Merge chain: ${prName(step)} is blocked.${note}`];
    if (step.state === "failed") return [`Merge chain: ${prName(step)} failed.${note}`];
    if (step.state !== "stuck") return [];
    return [`Merge chain: ${prName(step)} is merged, but its deploy looks stuck.${note && `${note}.`} Look at the deploy where it runs. The chain goes on by itself once GitHub hears that it finished.`];
  });
}

/** How many things a row has on the owner: his steps, and its merge chain when that is his to start or is held up. */
export const countOnYou = (row: Pick<Row, "status" | "onYou">, chain: Chain | undefined, now: number): number =>
  row.onYou.length + heldUp(chain).length + (chainAsks(row, chain, now) === "now" ? 1 : 0);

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
      const steps = row.onYou.filter((step) => readAsk(step.text).kind === part.name);
      const start = part.name === "press" && chain && asks === "now" ? chain : null;
      const held = part.name === "press" ? heldUp(chain) : [];
      const count = steps.length + held.length + (start ? 1 : 0);
      if (count === 0) continue;
      part.entries.push({ row, under, chain: start, held, steps });
      part.count += count;
    }
  }
  return { parts, notYet, count: parts.reduce((sum, part) => sum + part.count, 0) };
}
