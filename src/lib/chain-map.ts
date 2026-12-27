import type { Chain } from "./chain";
import { chainStatus } from "./chain-status";
import { layoutGraph, levels, type Graph } from "./graph";
import type { TreeRow } from "./store";
import { reach, waitState } from "./waits";

/**
 * Every merge chain that still has something to do, as one graph: each chain is a node, and a line
 * leads to it from each chain that a wait of it names (lib/waits). Nothing is declared for this. It
 * is read off the chains each time, so the graph and the chains cannot say different things.
 *
 * It holds the chains that are not done, the chains and rows those wait for, done or not, and the
 * chains that were done in the last day, so that one the owner has just started does not vanish
 * from under him when its last step is done.
 *
 * Chains that a line leads between, near or far, make a family, and each family is laid out by
 * itself. A chain with no line to it or from it stands alone.
 */

/** How a line stands: `standing` tells the owner to hold off, `over` that the chain it comes from is done, and `skipped` that he went ahead without it. */
export type LineState = "standing" | "over" | "skipped";

export type MapNode = {
  /** The row's id. */
  id: string;
  title: string;
  /** Null when the row is no longer in the list, because it was archived. */
  row: TreeRow | null;
  /** Null when the row has no merge chain yet. */
  chain: Chain | null;
};

/** A line from the chain that goes first to the one that waits for it. */
export type MapLine = { from: string; to: string; state: LineState };

/**
 * The same line where the chains stand in one column under each other: beside them, in a rail. It
 * goes from under the box in one place down to the head of the box in another. Rail 0 is the one
 * closest to the boxes. A chain that several wait for has one rail, and `branch` says that the
 * line sets out from the box before it on that rail, and not from the chain itself.
 */
export type RailLine = MapLine & { rail: number; start: number; end: number; branch: boolean };

export type Family = {
  /** In an order where every chain comes after the ones it waits for. */
  nodes: MapNode[];
  /** Where each stands when the family is drawn from left to right. */
  graph: Graph;
  lines: MapLine[];
  /** The lines when it is drawn from top to bottom, and how many rails they take. */
  rails: { lines: RailLine[]; count: number };
  /** Some of the chains wait for each other, so a line is missing. */
  loop: boolean;
};

export type ChainMap = { families: Family[]; alone: MapNode[] };

/** How long a chain that is done stays, in milliseconds. */
const STAYS_MS = 24 * 3_600_000;

const isDone = (chain: Chain) => chain.steps.every((step) => step.state === "done");

/**
 * Until when a chain that is done stays. A step that is done is not checked again, so its last check
 * is when it was done, and that can be long after its merge.
 */
const staysUntil = (chain: Chain) => Math.max(...chain.steps.map((step) => (step.checkedAt ? Date.parse(step.checkedAt) : 0))) + STAYS_MS;

/** The next time at which one of these chains has been done for a day, so that the graph has to be drawn again, or null. */
export function nextToGo(chains: Iterable<Chain>, now: number): number | null {
  const coming = [...chains].filter(isDone).map(staysUntil).filter((time) => time > now);
  return coming.length ? Math.min(...coming) : null;
}

const WORST: LineState[] = ["standing", "skipped", "over"];
/** What several lines that share a stretch say together: to hold off, when one of them does. */
export const together = (states: LineState[]): LineState => WORST.find((state) => states.includes(state)) ?? "over";

/** `rows` as listRows gives them, in the order the list is in. */
export function chainMap(rows: TreeRow[], chains: ReadonlyMap<string, Chain>, now: number): ChainMap {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const nodes = new Map<string, MapNode>();
  // A wait stays over when the row it was for gets another chain. That one was never waited for, so no line leads from it.
  const others = (chain: Chain) =>
    chain.waits.filter((wait) => {
      const first = wait.chain && chains.get(wait.chain.rowId);
      return wait.chain && (!wait.chainDoneAt || (first && isDone(first)));
    });
  const add = (id: string, title: string) => nodes.set(id, { id, title, row: byId.get(id) ?? null, chain: chains.get(id) ?? null });

  for (const row of rows) {
    const chain = chains.get(row.id);
    if (chain && (!isDone(chain) || staysUntil(chain) > now)) add(row.id, row.title);
  }
  // This also gets to the nodes it adds, so what an archived row's chain waits for is drawn too.
  for (const { chain } of nodes.values()) {
    if (!chain || isDone(chain)) continue;
    for (const { chain: first } of others(chain)) if (first && !nodes.has(first.rowId)) add(first.rowId, first.title);
  }

  const lines: MapLine[] = [];
  for (const { id, chain } of nodes.values()) {
    const said = new Map<string, LineState[]>(); // two waits of one chain can be for the same other one
    for (const wait of chain ? others(chain) : []) {
      const from = wait.chain?.rowId;
      if (from === undefined || from === id || !nodes.has(from)) continue;
      const state = wait.chainDoneAt ? "over" : waitState(wait, chain!, now) === "standing" ? "standing" : "skipped";
      said.set(from, [...(said.get(from) ?? []), state]);
    }
    for (const [from, states] of said) lines.push({ from, to: id, state: together(states) });
  }

  const families: Family[] = [];
  const alone: MapNode[] = [];
  const seen = new Set<string>();
  for (const node of nodes.values()) {
    if (seen.has(node.id)) continue;
    const kin = reach([node.id], (id) => lines.flatMap(({ from, to }) => (from === id ? [to] : to === id ? [from] : [])));
    for (const id of kin) seen.add(id);
    if (kin.size === 1) alone.push(node);
    else families.push(family([...nodes.values()].filter(({ id }) => kin.has(id)), lines.filter(({ from }) => kin.has(from))));
  }

  // What he can start now comes first, and what is done last.
  const rank = ({ chain }: MapNode) => {
    const { state } = chainStatus(chain!, () => "", now);
    return state === "ready" ? 0 : state === "done" ? 2 : 1;
  };
  return { families, alone: alone.sort((a, b) => rank(a) - rank(b)) };
}

function family(nodes: MapNode[], all: MapLine[]): Family {
  const order = followed(nodes.map(({ id }) => id), all);
  // Waiting for A and for B, where B waits for A, takes only the line from B. But once he went ahead with B, that way no
  // longer says to hold off for A, so a line that still stands is left out only where another way stands all along it.
  const holding = (id: string) => all.filter(({ to, state }) => to === id && state === "standing").map(({ from }) => from);
  const steps = order.map((key) => ({
    key,
    after: all.filter(({ to }) => to === key).map(({ from }) => from),
    keep: holding(key).filter((from) => !reach(holding(key).filter((other) => other !== from), holding).has(from)),
  }));
  const { parents } = levels(steps);
  const lines = order.flatMap((key) => parents.get(key)!.map((from) => all.find((line) => line.from === from && line.to === key)!));
  const place = new Map(order.map((id, at) => [id, at]));
  return {
    nodes: order.map((id) => nodes.find((node) => node.id === id)!),
    graph: layoutGraph(steps),
    lines,
    rails: railed(lines, place),
    loop: all.some(({ from, to }) => place.get(from)! >= place.get(to)!),
  };
}

/**
 * The chains so that each comes after the ones it waits for, and right after one of them where that
 * can be. Nothing stops two rows from waiting for each other: then the first of them goes first.
 */
function followed(ids: string[], lines: MapLine[]): string[] {
  const placed = new Set<string>();
  const place = (id: string) => {
    placed.add(id);
    for (const { from, to } of lines) if (from === id && isFree(to)) place(to);
  };
  const isFree = (id: string) => !placed.has(id) && lines.every(({ from, to }) => to !== id || placed.has(from));
  while (placed.size < ids.length) place(ids.find(isFree) ?? ids.find((id) => !placed.has(id))!);
  return [...placed];
}

/** Gives each chain that others wait for a rail of its own for as far as its line goes down, the short ones closest to the boxes. */
function railed(lines: MapLine[], place: Map<string, number>): Family["rails"] {
  const sources = [...new Set(lines.map(({ from }) => from))].map((from) => {
    const to = lines.filter((line) => line.from === from).sort((a, b) => place.get(a.to)! - place.get(b.to)!);
    return { start: place.get(from)!, end: place.get(to.at(-1)!.to)!, to };
  });
  sources.sort((a, b) => a.end - a.start - (b.end - b.start) || a.start - b.start);
  const taken: { start: number; end: number }[][] = [];
  const out: RailLine[] = [];
  for (const { start, end, to } of sources) {
    let rail = 0;
    while (taken[rail]?.some((other) => other.start < end && start < other.end)) rail += 1;
    (taken[rail] ??= []).push({ start, end });
    to.forEach((line, at) => out.push({ ...line, rail, start: at === 0 ? start : place.get(to[at - 1].to)!, end: place.get(line.to)!, branch: at > 0 }));
  }
  return { lines: out, count: taken.length };
}
