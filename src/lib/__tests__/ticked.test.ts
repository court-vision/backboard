import { expect, test } from "bun:test";

import { justTicked, tickedMark } from "../ticked";

const entry = (line: string) => ({ line, at: "2026-12-25T00:00:00.000Z", by: "owner" });

test("the mark leads to the line that was ticked, also when another was ticked after it", () => {
  const rows = [
    { id: "a", ticked: [entry("Try: the pane")] },
    { id: "b", ticked: [entry("Try: the pane"), entry("Decide: A or B?")] },
  ];
  const mark = tickedMark("b", "Try: the pane");
  expect(mark).toMatch(/^b\.[\w-]{12}$/);
  expect(justTicked(rows, mark)).toEqual({ row: "b", line: "Try: the pane" });
});

test("a line that was put back, a row that is gone and an address nobody made lead to nothing", () => {
  const mark = tickedMark("a", "Try: the pane");
  expect(justTicked([{ id: "a", ticked: [entry("Try: the phone")] }], mark)).toBeNull();
  expect(justTicked([{ id: "b", ticked: [entry("Try: the pane")] }], mark)).toBeNull();
  for (const other of [undefined, "", "a", "a.", "."]) expect(justTicked([{ id: "a", ticked: [entry("Try: the pane")] }], other)).toBeNull();
});
