import { describe, expect, test } from "bun:test";

import { ties } from "../nesting";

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
