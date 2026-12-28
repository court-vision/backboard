import { describe, expect, test } from "bun:test";

import type { Chain, Step } from "../chain";
import { chainMap, nextToGo, type ChainMap } from "../chain-map";
import type { TreeRow } from "../store";
import type { Wait } from "../waits";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

const row = (id: string) => ({ id, title: `The ${id} work`, depth: 0, status: "In review", onYou: [] }) as unknown as TreeRow;

/** A chain of one pull request, with a wait before it for each chain in `after`. One that is met is written "a!". */
function chain(rowId: string, after: string[] = [], input: { state?: Step["state"]; checkedAt?: string; mergedAt?: string; started?: boolean } = {}): Chain {
  const { state = "ready", checkedAt = ago(1), mergedAt = null, started = false } = input;
  const waits = after.map((name, position): Wait => {
    const met = name.endsWith("!");
    const on = name.replace("!", "");
    return { rowId, key: `after-${on}`, position, after: [], why: "It goes first.", from: null, chain: { rowId: on, title: `The ${on} work`, done: 0, total: 1 }, chainDoneAt: met ? ago(1) : null, event: null, eventAt: null };
  });
  const step = { rowId, key: "api", position: 9, repo: "acme/api", pr: 1, after: [], waits: waits.map((wait) => wait.key), state, checks: [], note: null, mergeSha: null, checkedAt, facts: mergedAt && { mergedAt } } as unknown as Step;
  return { rowId, startedAt: started ? ago(1) : null, startedBy: null, waivedAt: null, steps: [step], waits };
}

const map = (chains: Chain[], rows = chains.map((one) => one.rowId)) => chainMap(rows.map(row), new Map(chains.map((one) => [one.rowId, one])), NOW);
const ids = (nodes: { id: string }[]) => nodes.map((node) => node.id).join(" ");
const lines = (found: ChainMap) => found.families.flatMap((family) => family.lines.map((line) => `${line.from} > ${line.to} ${line.state}`));

describe("which chains are drawn, and the lines between them", () => {
  test("a chain that waits for another one has a line from it, and the rest stand alone", () => {
    const found = map([chain("c", ["b"]), chain("alone"), chain("b", ["a"]), chain("a")]);
    expect(found.families.map((family) => ids(family.nodes))).toEqual(["a b c"]);
    expect(lines(found)).toEqual(["a > b standing", "b > c standing"]);
    expect(found.families[0].graph).toMatchObject({ columns: 3, lanes: 1 });
    expect(ids(found.alone)).toBe("alone");
  });

  test("a chain that is done is left out, but for the last day and for a chain that waited for it", () => {
    const done = { state: "done" as const };
    const found = map([chain("old", [], { ...done, checkedAt: ago(30) }), chain("new", [], { ...done, checkedAt: ago(3) }), chain("before", [], { ...done, checkedAt: ago(90) }), chain("next", ["before!"])]);
    expect(found.families.map((family) => ids(family.nodes))).toEqual(["before next"]);
    expect(lines(found)).toEqual(["before > next over"]);
    expect(ids(found.alone)).toBe("new");
  });

  test("the day counts from when the chain was done, however long before that it was merged", () => {
    expect(ids(map([chain("slow", [], { state: "done", mergedAt: ago(40), checkedAt: ago(1) })]).alone)).toBe("slow");
  });

  test("a done chain does not bring back what it once waited for", () => {
    const found = map([chain("first", [], { state: "done", checkedAt: ago(90) }), chain("new", ["first!"], { state: "done", checkedAt: ago(3) })]);
    expect(found.families).toEqual([]);
    expect(ids(found.alone)).toBe("new");
  });

  test("a wait that is over has no line once the row it was for has another chain", () => {
    const found = map([chain("before"), chain("next", ["before!"])]);
    expect(found.families).toEqual([]);
    expect(ids(found.alone)).toBe("before next");
    // Nor is that row brought in when it is archived, or has no chain now.
    expect(ids(map([chain("before"), chain("next", ["before!", "none!"])], ["next", "none"]).alone)).toBe("next");
  });

  test("the graph is drawn again when the next chain that is done has had its day", () => {
    const done = (id: string, hours: number) => chain(id, [], { state: "done", checkedAt: ago(hours) });
    expect(nextToGo([done("gone", 30), done("a", 3), done("b", 5), chain("left", [], { checkedAt: ago(20) })], NOW)).toBe(NOW + 19 * 3_600_000);
    expect(nextToGo([done("gone", 30), chain("left")], NOW)).toBe(null);
  });

  test("a line says when he went ahead without the other chain", () => {
    expect(lines(map([chain("a"), chain("b", ["a"], { started: true })]))).toEqual(["a > b skipped"]);
  });

  test("a row that has no chain yet, or is archived, is drawn when a chain waits for it", () => {
    const found = map([chain("b", ["none", "gone"]), chain("gone")], ["none", "b"]);
    const nodes = found.families[0].nodes.map(({ id, title, row, chain }) => ({ id, title, listed: row !== null, chain: chain !== null }));
    expect(nodes).toEqual([
      { id: "none", title: "The none work", listed: true, chain: false },
      { id: "gone", title: "The gone work", listed: false, chain: true },
      { id: "b", title: "The b work", listed: true, chain: true },
    ]);
  });

  test("what an archived row's chain waits for is drawn too, as far back as it goes", () => {
    const found = map([chain("a", ["gone"]), chain("gone", ["older"]), chain("older", ["oldest"]), chain("oldest")], ["a"]);
    expect(lines(found)).toEqual(["oldest > older standing", "older > gone standing", "gone > a standing"]);
  });

  test("an archived row's chain is not drawn for itself", () => {
    expect(map([chain("gone")], [])).toEqual({ families: [], alone: [] });
  });

  test("of the chains that stand alone, those he can start come first and those that are done last", () => {
    const found = map([chain("done", [], { state: "done" }), chain("blocked", [], { state: "blocked" }), chain("ready")]);
    expect(ids(found.alone)).toBe("ready blocked done");
  });
});

describe("the order of a family", () => {
  test("each chain comes after all it waits for, and right after one of them where that can be", () => {
    const [family] = map([chain("a"), chain("b", ["a"]), chain("c", ["a"]), chain("under-b", ["b"]), chain("last", ["under-b", "c"])]).families;
    expect(ids(family.nodes)).toBe("a b under-b c last");
    expect(family.loop).toBe(false);
  });

  test("waiting for a chain and for the one before it draws only the nearer line", () => {
    expect(lines(map([chain("a"), chain("b", ["a"]), chain("c", ["a", "b"])]))).toEqual(["a > b standing", "b > c standing"]);
  });

  test("the line to the one further back is drawn as well when he went ahead with the nearer one", () => {
    const running = map([chain("a"), chain("b", ["a"], { started: true }), chain("c", ["a", "b"])]);
    expect(lines(running)).toEqual(["a > b skipped", "a > c standing", "b > c standing"]);
    const through = map([chain("a"), chain("b", ["a"], { started: true, state: "done" }), chain("c", ["a", "b!"])]);
    expect(lines(through)).toEqual(["a > b skipped", "a > c standing", "b > c over"]);
    expect(through.families[0].graph).toMatchObject({ columns: 3, lanes: 2 });
  });

  test("two chains that wait for each other are both drawn, and it says that a line is missing", () => {
    const [family] = map([chain("a", ["b"]), chain("b", ["a"])]).families;
    expect(ids(family.nodes)).toBe("a b");
    expect(family.lines.map((line) => `${line.from} > ${line.to}`)).toEqual(["a > b"]);
    expect(family.loop).toBe(true);
  });
});

describe("the lines beside the boxes", () => {
  const rails = (chains: Chain[]) => {
    const { lines, count } = map(chains).families[0].rails;
    return { count, lines: lines.map(({ from, to, rail, start, end, branch }) => `${from} > ${to}: rail ${rail}, ${start} to ${end}${branch ? ", branch" : ""}`) };
  };

  test("chains one after the other share a rail", () => {
    expect(rails([chain("a"), chain("b", ["a"]), chain("c", ["b"])])).toEqual({ count: 1, lines: ["a > b: rail 0, 0 to 1", "b > c: rail 0, 1 to 2"] });
  });

  test("a chain that several wait for has one rail, further out than a short one it runs past", () => {
    // Boxes from top to bottom: a, b, low, c.
    expect(rails([chain("a"), chain("b", ["a"]), chain("low", ["b"]), chain("c", ["a"])])).toEqual({
      count: 2,
      lines: ["b > low: rail 0, 1 to 2", "a > b: rail 1, 0 to 1", "a > c: rail 1, 1 to 3, branch"],
    });
  });
});
