import { describe, expect, test } from "bun:test";

import { isDone, isLater, sectionRows as sectionsOf, type Section } from "../sections";
import type { TreeRow } from "../store";

let position = 0;
function row(id: string, status: string, depth = 0, onYou: string[] = []): TreeRow {
  position += 1;
  return {
    id,
    parentId: null,
    title: id,
    status,
    waitingOn: null,
    onYou: onYou.map((text) => ({ key: `0 ${text}`, text, under: "" })),
    threadUrl: null,
    position,
    archived: false,
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    updatedBy: null,
    depth,
    childCount: 0,
    version: 1,
    planDone: 0,
    planTotal: 0,
  };
}

const sectionRows = (rows: TreeRow[]) => sectionsOf(rows, (one) => one.onYou.length);
/** The sections as "name: ids", one line each. */
const shape = (sections: Section[]) => sections.map((section) => `${section.name}: ${section.rows.map((r) => r.id).join(" ")}`);

describe("the list's three sections", () => {
  test("only the words Done and Later set a row aside, however they are cased", () => {
    expect(["Done", " done ", "DONE"].every(isDone)).toBe(true);
    expect(["Done soon", "Live", "Finished", "In review", "Later", ""].some(isDone)).toBe(false);
    expect(["Later", " later", "LATER"].every(isLater)).toBe(true);
    expect(["Later this month", "Waiting", "Not started", "Done", ""].some(isLater)).toBe(false);
  });

  test("every top-level row is in one section: live first, then later, then done, each in the order the rows had", () => {
    const sections = sectionRows([
      row("tool", "Done"),
      row("rust", "On you"),
      row("espn", "Later"),
      row("phones", "done"),
      row("runner", "In progress"),
      row("yahoo", "Waiting"),
      row("observability", "later"),
      row("cuts", "Done"),
      row("anything", "Whatever a thread wrote"),
    ]);
    expect(shape(sections)).toEqual(["live: rust runner yahoo anything", "later: espn observability", "done: tool phones cuts"]);
  });

  test("a section with no rows is left out", () => {
    expect(shape(sectionRows([row("a", "In progress"), row("b", "Waiting", 1)]))).toEqual(["live: a b"]);
    expect(shape(sectionRows([row("a", "Done"), row("b", "Done")]))).toEqual(["done: a b"]);
    expect(sectionRows([])).toEqual([]);
  });

  test("a row goes to its section with the rows under it, at any depth", () => {
    const sections = sectionRows([
      row("runner", "In progress"),
      row("step-1", "Done", 1),
      row("step-2", "Later", 1),
      row("win", "Done"),
      row("model", "Done", 1),
      row("fit", "done", 2),
    ]);
    // Rows under a live row stay with it, whatever their own status.
    expect(shape(sections)).toEqual(["live: runner step-1 step-2", "done: win model fit"]);
  });

  test("a done row with anything under it that is not done stays live, so open work is never out of sight", () => {
    expect(shape(sectionRows([row("win", "Done"), row("model", "Done", 1), row("chart", "In review", 2)]))).toEqual(["live: win model chart"]);
    // Work for later is not finished work.
    expect(shape(sectionRows([row("win", "Done"), row("polish", "Later", 1)]))).toEqual(["live: win polish"]);
  });

  test("a row for later may hold rows that are for later or done, and stays live when one of them is open", () => {
    expect(shape(sectionRows([row("parked", "Later"), row("espn", "Later", 1), row("old", "Done", 1), row("open", "Waiting")]))).toEqual([
      "live: open",
      "later: parked espn old",
    ]);
    expect(shape(sectionRows([row("parked", "Later"), row("espn", "Later", 1), row("calendar", "Waiting", 1)]))).toEqual(["live: parked espn calendar"]);
  });

  test("a section says how much is on the owner inside it", () => {
    const sections = sectionRows([row("cuts", "Done", 0, ["Read the dry run"]), row("tool", "Done"), row("sub", "Done", 1, ["a", "b"]), row("rust", "On you", 0, ["Merge"])]);
    expect(sections.map((section) => [section.name, section.onYou])).toEqual([
      ["live", 1],
      ["done", 3],
    ]);
  });

  test("a list that does not start at the top level keeps its first rows together", () => {
    expect(shape(sectionRows([row("child", "Done", 1), row("top", "Waiting")]))).toEqual(["live: top", "done: child"]);
  });
});
