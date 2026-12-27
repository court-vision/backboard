/**
 * Lays a merge chain out as a directed graph, left to right: a step sits one
 * column after the last step it waits for, and steps that can merge side by
 * side sit in lanes under each other. A chain where each step waits for the
 * one before it comes out as one lane, which is a progress bar.
 *
 * This only says which column and lane everything is in. What it looks like is
 * the screen's (components/chain-graph.tsx).
 */

import { inOrder, type Chain } from "./chain";
import { everyStep, isWait } from "./waits";

/** `keep` names the steps in `after` that have a line of their own even where a longer way leads from them too. */
type Input = { key: string; after: string[]; keep?: string[] };

export type GraphNode = { key: string; column: number; lane: number };
/** A line across a column that holds no step in that lane: it carries `from` on to a later column. */
export type GraphPass = { from: string; column: number; lane: number };
/** A line across the gap after `column`, from one lane to another. `from` is the step it leaves. */
export type GraphLink = { from: string; column: number; fromLane: number; toLane: number };

export type Graph = { columns: number; lanes: number; nodes: GraphNode[]; passes: GraphPass[]; links: GraphLink[] };

/**
 * The column each step stands in, and the steps right before it. Waiting for A and for B, where B
 * already waits for A, says no more than waiting for B, so only B is right before it.
 */
export function levels(steps: Input[]): { column: Map<string, number>; parents: Map<string, string[]> } {
  const column = new Map<string, number>();
  const above = new Map<string, Set<string>>(); // every step that has to be done before this one, near or far
  const parents = new Map<string, string[]>();
  for (const step of steps) {
    const after = step.after.filter((key) => column.has(key));
    const near = after.filter((key) => step.keep?.includes(key) || !after.some((other) => other !== key && above.get(other)!.has(key)));
    parents.set(step.key, near);
    above.set(step.key, new Set(after.flatMap((key) => [key, ...above.get(key)!])));
    column.set(step.key, after.length ? Math.max(...after.map((key) => column.get(key)!)) + 1 : 0);
  }
  return { column, parents };
}

/**
 * `steps` in an order where every step comes after the steps it waits for
 * (inOrder in chain.ts gives one). A name in `after` that is no step is left out.
 */
export function layoutGraph(steps: Input[]): Graph {
  const { column, parents } = levels(steps);
  const columns = steps.length ? Math.max(...column.values()) + 1 : 0;

  // How far each step's line has to be carried: to the last column where a step waits for it.
  const reach = new Map<string, number>();
  for (const [key, near] of parents) for (const parent of near) reach.set(parent, Math.max(reach.get(parent) ?? 0, column.get(key)!));

  const nodes: GraphNode[] = [];
  const passes: GraphPass[] = [];
  const links: GraphLink[] = [];
  let lanes = 0;
  let before = new Map<string, number>(); // the lane each step's line is in, in the column before
  for (let at = 0; at < columns; at += 1) {
    const items = [
      ...steps
        .filter((step) => column.get(step.key) === at)
        .map((step) => ({ key: step.key, isStep: true, sources: parents.get(step.key)! })),
      ...[...before.keys()].filter((key) => reach.get(key)! > at).map((key) => ({ key, isStep: false, sources: [key] })),
    ].map((item) => ({ ...item, wants: item.sources.length ? Math.min(...item.sources.map((key) => before.get(key)!)) : 0 }));
    // Each item goes as close under the lane it comes from as the ones over it leave room for.
    items.sort((a, b) => a.wants - b.wants);
    const here = new Map<string, number>();
    let next = 0;
    for (const item of items) {
      const lane = Math.max(next, item.wants);
      next = lane + 1;
      if (item.isStep) nodes.push({ key: item.key, column: at, lane });
      else passes.push({ from: item.key, column: at, lane });
      for (const source of item.sources) links.push({ from: source, column: at - 1, fromLane: before.get(source)!, toLane: lane });
      if ((reach.get(item.key) ?? 0) > at) here.set(item.key, lane);
    }
    lanes = Math.max(lanes, next);
    before = here;
  }
  return { columns, lanes, nodes, passes, links };
}

/** A chain laid out with its waits (lib/waits), which a pull request keeps apart from the steps that have to be done before it. */
export const chainGraph = (chain: Chain): Graph =>
  layoutGraph(inOrder(everyStep(chain).map((step) => ({ key: step.key, after: isWait(step) ? step.after : [...step.after, ...step.waits] }))));

/** A line from one place to another, in lanes across and lines down. It is open once each step in `from` is behind it. */
export type Stroke = { from: string[]; x1: number; y1: number; x2: number; y2: number };

/**
 * The same graph from top to bottom, for a list with one step on each line: the steps in the order
 * they are listed in, and the strokes that tie them together. The steps of a column stand on lines
 * right under each other, each in its own lane, and a lane goes past the lines of the others.
 */
export function downGraph({ nodes, passes, links }: Graph): { order: GraphNode[]; strokes: Stroke[] } {
  const order = [...nodes].sort((a, b) => a.column - b.column || a.lane - b.lane);
  const first = new Map<number, number>(); // the lines a column begins and ends on
  const last = new Map<number, number>();
  order.forEach((node, line) => {
    if (!first.has(node.column)) first.set(node.column, line);
    last.set(node.column, line);
  });
  const strokes: Stroke[] = [];
  const add = (from: string[], x1: number, y1: number, x2: number, y2: number) => {
    if (y1 !== y2) strokes.push({ from, x1, y1, x2, y2 });
  };
  order.forEach(({ key, column, lane }, line) => {
    const into = links.filter((link) => link.column === column - 1 && link.toLane === lane).map((link) => link.from);
    if (into.length) add(into, lane, first.get(column)!, lane, line);
    if (links.some((link) => link.column === column && link.from === key)) add([key], lane, line, lane, last.get(column)!);
  });
  for (const pass of passes) add([pass.from], pass.lane, first.get(pass.column)!, pass.lane, last.get(pass.column)!);
  for (const link of links) add([link.from], link.fromLane, last.get(link.column)!, link.toLane, first.get(link.column + 1)!);
  return { order, strokes };
}
