import { describe, expect, test } from "bun:test";

import { kin, ties } from "../nesting";

const of = (...depths: number[]) => ties(depths.map((depth) => ({ depth })));

describe("the lines from a row to the rows under it", () => {
  test("a top-level row has none, and the last row of a family ends its line", () => {
    expect(of(0, 1, 1, 0, 1)).toEqual([[], ["branch"], ["end"], [], ["end"]]);
  });

  test("a line goes on past the rows under a row that has more beside it", () => {
    expect(of(0, 1, 2, 2, 1)).toEqual([[], ["branch"], ["past", "branch"], ["past", "end"], ["end"]]);
  });

  test("a line that ended does not go on past what hangs from its last row", () => {
    expect(of(0, 1, 1, 2, 3, 0)).toEqual([[], ["branch"], ["end"], ["none", "end"], ["none", "none", "end"], []]);
  });

  test("one family never reaches into the next", () => {
    expect(of(0, 1, 2, 0, 1, 1)).toEqual([[], ["end"], ["none", "end"], [], ["branch"], ["end"]]);
    expect(of()).toEqual([]);
  });
});

describe("the rows above a row and the rows under it", () => {
  /** Each row as "above > row > under", for rows given as a name and a depth. */
  const read = (...rows: [string, number][]) => {
    const list = rows.map(([id, depth]) => ({ id, depth }));
    const ids = (some: { id: string }[]) => some.map((row) => row.id).join(" ");
    return kin(list).map(({ above, under }, index) => `${ids(above)} > ${list[index].id} > ${ids(under)}`.trim());
  };

  test("a row has every row under it, at any depth, and is told apart from the rows beside it", () => {
    expect(read(["a", 0], ["a1", 1], ["a1x", 2], ["a1y", 2], ["a2", 1], ["b", 0], ["b1", 1])).toEqual([
      "> a > a1 a1x a1y a2",
      "a > a1 > a1x a1y",
      "a a1 > a1x >",
      "a a1 > a1y >",
      "a > a2 >",
      "> b > b1",
      "b > b1 >",
    ]);
  });

  test("rows with nothing under them have no kin, and no rows give none", () => {
    expect(read(["a", 0], ["b", 0])).toEqual(["> a >", "> b >"]);
    expect(read()).toEqual([]);
  });
});
