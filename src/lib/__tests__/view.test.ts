import { describe, expect, test } from "bun:test";

import { viewFrom, viewQuery, type View } from "../view";

describe("the view in an address", () => {
  const read = (query: string) => {
    const params = new URLSearchParams(query);
    return viewFrom((name) => params.get(name));
  };

  test("goes out and comes back the same", () => {
    for (const view of [
      { list: "all", q: "" },
      { list: "you", q: "" },
      { list: "chains", q: "" },
      { list: "all", q: "backend#226 & more" },
      { list: "you", q: '"merge chain" +1' },
    ] satisfies View[]) {
      expect(read(viewQuery(view))).toEqual(view);
    }
    expect(viewQuery({ list: "all", q: "" })).toBe("");
    expect(viewQuery({ list: "you", q: "a b" })).toBe("?on=you&q=a+b");
  });

  test("anything else in an address is no view and no search", () => {
    expect(read("?on=me&q=%20%20")).toEqual({ list: "all", q: "" });
    expect(viewFrom((name) => (name === "q" ? ["a", "b"] : undefined))).toEqual({ list: "all", q: "" });
  });
});
