import { describe, expect, test } from "bun:test";

import { viewFrom, viewQuery } from "../view";

describe("the view in an address", () => {
  const read = (query: string) => {
    const params = new URLSearchParams(query);
    return viewFrom((name) => params.get(name));
  };

  test("goes out and comes back the same", () => {
    for (const view of [
      { onlyMine: false, q: "" },
      { onlyMine: true, q: "" },
      { onlyMine: false, q: "backend#226 & more" },
      { onlyMine: true, q: '"merge chain" +1' },
    ]) {
      expect(read(viewQuery(view))).toEqual(view);
    }
    expect(viewQuery({ onlyMine: false, q: "" })).toBe("");
    expect(viewQuery({ onlyMine: true, q: "a b" })).toBe("?on=you&q=a+b");
  });

  test("anything else in an address is no view and no search", () => {
    expect(read("?on=me&q=%20%20")).toEqual({ onlyMine: false, q: "" });
    expect(viewFrom((name) => (name === "q" ? ["a", "b"] : undefined))).toEqual({ onlyMine: false, q: "" });
  });
});
