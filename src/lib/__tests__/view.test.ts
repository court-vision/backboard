import { describe, expect, test } from "bun:test";

import { docPath, resultPath, rowPath, versionFrom, viewFrom, viewQuery, type View } from "../view";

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
      { list: "docs", q: "" },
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

test("a row and a design doc have addresses of their own, and a version is a number", () => {
  expect([rowPath("exports"), docPath("exports")]).toEqual(["/r/exports", "/d/exports"]);
  expect([resultPath({ row: { id: "exports" } }), resultPath({ doc: true, row: { id: "exports" } })]).toEqual(["/r/exports", "/d/exports"]);
  expect(["3", "0x3", "", "-1", "1234567890", ["3"], undefined].map(versionFrom)).toEqual([3, undefined, undefined, undefined, undefined, undefined, undefined]);
});
