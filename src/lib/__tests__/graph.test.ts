import { describe, expect, test } from "bun:test";

import { downGraph, layoutGraph } from "../graph";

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

describe("the same graph from top to bottom", () => {
  const down = (steps: [string, string[]][]) => {
    const { order, strokes } = downGraph(at(steps));
    return { order: order.map(({ key, lane }) => `${key} ${lane}`), strokes: strokes.map(({ from, x1, y1, x2, y2 }) => `${from.join("+")}: ${x1},${y1} to ${x2},${y2}`) };
  };

  test("a chain in a line is one lane, tied from each step to the next", () => {
    expect(down([["a", []], ["b", ["a"]], ["c", ["b"]]])).toEqual({ order: ["a 0", "b 0", "c 0"], strokes: ["a: 0,0 to 0,1", "b: 0,1 to 0,2"] });
  });

  test("steps side by side stand on lines of their own, and each lane goes past the other's line", () => {
    const { order, strokes } = down([["api", []], ["cron", ["api"]], ["dp", ["api"]], ["web", ["cron", "dp"]]]);
    expect(order).toEqual(["api 0", "cron 0", "dp 1", "web 0"]);
    expect(strokes.sort()).toEqual([
      "api: 0,0 to 0,1", // to cron
      "api: 0,0 to 1,1", // out to dp's lane,
      "api: 1,1 to 1,2", // and past cron's line to dp
      "cron: 0,1 to 0,2", // past dp's line,
      "cron: 0,2 to 0,3", // to web
      "dp: 1,2 to 0,3",
    ]);
  });

  test("every step is reached from each one before it, whatever the chain", () => {
    for (let pick = 0; pick < 2 ** 10; pick += 7) {
      let bit = 0;
      const steps = Array.from({ length: 5 }, (_, i): [string, string[]] => [`s${i}`, Array.from({ length: i }, (_, j) => j).flatMap((j) => ((pick >> bit++) & 1 ? [`s${j}`] : []))]);
      const { order, strokes } = downGraph(at(steps));
      const place = new Map(order.map(({ key, lane }, line) => [key, `${lane},${line}`]));
      const reached = (key: string) => {
        const spots = new Set([place.get(key)!]);
        for (const spot of spots) for (const { x1, y1, x2, y2 } of strokes) if (`${x1},${y1}` === spot) spots.add(`${x2},${y2}`);
        return spots;
      };
      for (const [key, after] of steps) for (const other of after) expect(reached(other).has(place.get(key)!)).toBe(true);
    }
  });
});
