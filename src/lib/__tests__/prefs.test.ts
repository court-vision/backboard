import { describe, expect, test } from "bun:test";

import { clampListWidth, COLLAPSED_MAX, collapsedValue, LIST_WIDTH, parseCollapsed, parseListHidden, parseListWidth, parseSections, parseSort, ROW_MIN, sectionOpen, sectionsValue } from "../prefs";

describe("the list's width", () => {
  test("a missing or odd cookie gives the width the screen starts with", () => {
    for (const value of [undefined, "", "wide", "12.5", "-300", "1e3", "999999"]) {
      expect(parseListWidth(value)).toBe(LIST_WIDTH.start);
    }
  });

  test("a stored width is kept, held between the least and the most", () => {
    expect(parseListWidth("412")).toBe(412);
    expect(parseListWidth("10")).toBe(LIST_WIDTH.min);
    expect(parseListWidth("5000")).toBe(LIST_WIDTH.max);
  });

  test("with the room known, the row keeps its share and the list never goes under its least", () => {
    expect(clampListWidth(700, 900)).toBe(900 - ROW_MIN);
    expect(clampListWidth(700, 2400)).toBe(700);
    expect(clampListWidth(900, 2400)).toBe(LIST_WIDTH.max);
    expect(clampListWidth(500, 500)).toBe(LIST_WIDTH.min);
    expect(clampListWidth(Number.NaN, 2400)).toBe(LIST_WIDTH.start);
    expect(clampListWidth(301.6)).toBe(302);
  });

  test("the list is hidden only when the cookie says so", () => {
    expect(parseListHidden("1")).toBe(true);
    for (const value of [undefined, "", "0", "true"]) expect(parseListHidden(value)).toBe(false);
  });
});

describe("the order of the list", () => {
  test("a missing or odd cookie gives the order the threads put the rows in", () => {
    expect(parseSort("updated")).toBe("updated");
    expect(parseSort("title-z")).toBe("title-z");
    for (const value of [undefined, "", "Updated", "constructor", "title;x"]) expect(parseSort(value)).toBe("placed");
  });
});

describe("the sections he opened and closed", () => {
  test("the cookie reads back as it was written, and anything else in it is dropped", () => {
    expect(parseSections("later-1_done-0")).toEqual({ later: true, done: false });
    expect(sectionsValue({ done: false, later: true })).toBe("later-1_done-0");
    expect(parseSections(sectionsValue({ live: false }))).toEqual({ live: false });
    expect(parseSections("later-2_other-1_done_-1_live-1x")).toEqual({});
    expect(parseSections(undefined)).toEqual({});
    expect(sectionsValue({})).toBe("");
  });

  test("a section is open as he left it, and starts as the screen has it", () => {
    expect(sectionOpen("live", {}, false)).toBe(true);
    expect(sectionOpen("later", {}, false)).toBe(false);
    expect(sectionOpen("done", {}, false)).toBe(false);
    expect(sectionOpen("live", { live: false }, false)).toBe(false);
    expect(sectionOpen("done", { done: true }, false)).toBe(true);
  });

  test("the parts of what is on him are kept in the same cookie, and start open", () => {
    expect(parseSections("done-1_try-0_unsorted-1")).toEqual({ done: true, try: false, unsorted: true });
    expect(sectionsValue({ try: false, later: true, press: true })).toBe("later-1_press-1_try-0");
    expect(sectionOpen("press", {}, false)).toBe(true);
    expect(sectionOpen("try", { try: false }, false)).toBe(false);
  });

  test("the section that holds the open row is open whatever he chose", () => {
    expect(sectionOpen("done", { done: false }, true)).toBe(true);
    expect(sectionOpen("later", {}, true)).toBe(true);
  });
});

describe("the rows he collapsed", () => {
  test("the cookie reads back as it was written, and what cannot be a row's id is dropped", () => {
    const ids = ["trigger-runner", "d2", "2026-plan"];
    expect([...parseCollapsed(collapsedValue(ids))]).toEqual(ids);
    expect([...parseCollapsed("phones__Bad_-x_a;b_d2_d2")]).toEqual(["phones", "d2"]);
    for (const value of [undefined, "", "_"]) expect(parseCollapsed(value).size).toBe(0);
    expect(collapsedValue([])).toBe("");
  });

  test("when they do not all fit in a cookie, the last ones he collapsed are kept", () => {
    const ids = Array.from({ length: 400 }, (_, index) => `a-row-with-a-long-id-${index}`);
    const value = collapsedValue(ids);
    const kept = [...parseCollapsed(value)];
    expect(value.length).toBeLessThanOrEqual(COLLAPSED_MAX);
    expect(kept.length).toBeGreaterThan(100);
    expect(kept).toEqual(ids.slice(-kept.length));
  });
});
