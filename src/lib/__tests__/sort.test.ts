import { describe, expect, test } from "bun:test";

import { sortRows as sorted, timeShown, type SortName } from "../sort";
import type { TreeRow } from "../store";

const row = (id: string, depth: number, input: Partial<TreeRow> = {}) =>
  ({ id, depth, title: id, onYou: [], createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...input }) as TreeRow;
const steps = (count: number) => Array.from({ length: count }, (_, at) => ({ key: `${at} Try: it`, text: "Try: it", under: "" }));
const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T00:00:00.000Z`;
const sortRows = (rows: TreeRow[], sort: SortName) => sorted(rows, sort, (one) => one.onYou.length);
const order = (rows: TreeRow[], sort: SortName) => sortRows(rows, sort).map((one) => one.id);

const ROWS = [
  row("phone", 0, { title: "Phone screens", createdAt: day(3), updatedAt: day(5) }),
  row("phone-2", 1, { title: "Step 10", createdAt: day(4), updatedAt: day(20), onYou: steps(1) }),
  row("phone-1", 1, { title: "step 9", createdAt: day(5), updatedAt: day(6), onYou: steps(2) }),
  row("alerts", 0, { title: "alerts", createdAt: day(1), updatedAt: day(12), onYou: steps(2) }),
  row("engine", 0, { title: "Engine", createdAt: day(8), updatedAt: day(8) }),
];

describe("the order of the list", () => {
  test("a row stays under the row above it, in every order", () => {
    const depths = (sort: SortName) => sortRows(ROWS, sort).map((one) => [one.id, one.depth]);
    for (const sort of ["placed", "updated", "stale", "newest", "oldest", "title", "title-z", "you"] as const) {
      const out = depths(sort);
      expect(out).toHaveLength(ROWS.length);
      const at = out.findIndex(([id]) => id === "phone");
      expect(out.slice(at + 1, at + 3).map(([id]) => id).sort()).toEqual(["phone-1", "phone-2"]);
    }
    expect(order(ROWS, "placed")).toEqual(ROWS.map((one) => one.id));
  });

  test("by time, where a change under a row counts as a change to it", () => {
    expect(order(ROWS, "updated")).toEqual(["phone", "phone-2", "phone-1", "alerts", "engine"]);
    expect(order(ROWS, "stale")).toEqual(["engine", "alerts", "phone", "phone-1", "phone-2"]);
    expect(order(ROWS, "newest")).toEqual(["engine", "phone", "phone-1", "phone-2", "alerts"]);
    expect(order(ROWS, "oldest")).toEqual(["alerts", "phone", "phone-2", "phone-1", "engine"]);
  });

  test("by title, whatever the case, and 9 before 10", () => {
    expect(order(ROWS, "title")).toEqual(["alerts", "engine", "phone", "phone-1", "phone-2"]);
    expect(order(ROWS, "title-z")).toEqual(["phone", "phone-2", "phone-1", "engine", "alerts"]);
  });

  test("by how much is on the owner, counting the rows under a row, and ties keep their order", () => {
    expect(order(ROWS, "you")).toEqual(["phone", "phone-1", "phone-2", "alerts", "engine"]);
    const same = [row("b", 0), row("a", 0), row("c", 0)];
    expect(order(same, "updated")).toEqual(["b", "a", "c"]);
  });

  test("the rows handed in are left as they are", () => {
    const before = ROWS.map((one) => one.id);
    sortRows(ROWS, "title");
    expect(ROWS.map((one) => one.id)).toEqual(before);
  });

  test("a row shows the time its order goes by", () => {
    expect(timeShown(ROWS[0], "newest")).toBe(day(3));
    expect(timeShown(ROWS[0], "updated")).toBe(day(5));
    expect(timeShown(ROWS[0], "placed")).toBe(day(5));
  });
});
