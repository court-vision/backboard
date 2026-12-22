import { describe, expect, test } from "bun:test";

import { layoutGraph } from "../graph";

const at = (steps: [string, string[]][]) => {
  const graph = layoutGraph(steps.map(([key, after]) => ({ key, after })));
  return { ...graph, places: Object.fromEntries(graph.nodes.map((node) => [node.key, [node.column, node.lane]])) };
};

describe("a merge chain as a graph", () => {
  test("a chain in a line is one lane, a step in each column: a progress bar", () => {
    const graph = at([["a", []], ["b", ["a"]], ["c", ["b"]]]);
    expect(graph).toMatchObject({ columns: 3, lanes: 1, places: { a: [0, 0], b: [1, 0], c: [2, 0] }, passes: [] });
    expect(graph.links).toEqual([
      { from: "a", column: 0, fromLane: 0, toLane: 0 },
      { from: "b", column: 1, fromLane: 0, toLane: 0 },
    ]);
  });

  test("steps that wait for the same one sit side by side, and join again where one waits for them all", () => {
    const graph = at([["api", []], ["cron", ["api"]], ["dp", ["api"]], ["web", ["cron", "dp"]]]);
    expect(graph).toMatchObject({ columns: 3, lanes: 2, places: { api: [0, 0], cron: [1, 0], dp: [1, 1], web: [2, 0] } });
    expect(graph.links.filter((link) => link.column === 1)).toEqual([
      { from: "cron", column: 1, fromLane: 0, toLane: 0 },
      { from: "dp", column: 1, fromLane: 1, toLane: 0 },
    ]);
  });

  test("waiting for a step and for one before it draws only the nearer line", () => {
    const graph = at([["a", []], ["b", ["a"]], ["c", ["a", "b"]]]);
    expect(graph).toMatchObject({ columns: 3, lanes: 1, passes: [] });
    expect(graph.links).toHaveLength(2);
  });

  test("a line that skips a column passes it in a lane of its own", () => {
    // d waits for b and for x, and x is two columns before it.
    const graph = at([["x", []], ["a", []], ["b", ["a"]], ["d", ["b", "x"]]]);
    expect(graph.places).toEqual({ x: [0, 0], a: [0, 1], b: [1, 1], d: [2, 0] });
    expect(graph.passes).toEqual([{ from: "x", column: 1, lane: 0 }]);
    expect(graph.links).toContainEqual({ from: "x", column: 1, fromLane: 0, toLane: 0 });
  });

  test("no two things share a place, whatever the chain", () => {
    // Every chain of six steps where each waits for any of the ones before it, sampled evenly.
    for (let pick = 0; pick < 2 ** 15; pick += 37) {
      let bit = 0;
      const steps = Array.from({ length: 6 }, (_, i): [string, string[]] => [
        `s${i}`,
        Array.from({ length: i }, (_, j) => j).flatMap((j) => ((pick >> bit++) & 1 ? [`s${j}`] : [])),
      ]);
      const graph = at(steps);
      const taken = [...graph.nodes, ...graph.passes].map((item) => `${item.column}/${item.lane}`);
      expect(new Set(taken).size).toBe(taken.length);
      expect(graph.nodes).toHaveLength(6);
      for (const [key, after] of steps) for (const other of after) expect(graph.places[other][0]).toBeLessThan(graph.places[key][0]);
      expect(Math.max(...[...graph.nodes, ...graph.passes].map((item) => item.lane)) + 1).toBe(graph.lanes);
    }
  });

  test("nothing to draw, and a name that is no step, are both fine", () => {
    expect(layoutGraph([])).toEqual({ columns: 0, lanes: 0, nodes: [], passes: [], links: [] });
    expect(at([["a", ["gone"]]]).places).toEqual({ a: [0, 0] });
  });
});
