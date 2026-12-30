import { describe, expect, test } from "bun:test";

import { asked, countEdits, maybeSaved, withEdit, without, type Edit, type Edits } from "../saving";

const seen = "- the text under it";
const ticked: Edit = { was: false, done: true, note: "", seen };
const NONE: Edits = {};

describe("what is not saved yet", () => {
  test("a step he put back as it was is not in it, and neither is a row with no other", () => {
    const one = withEdit(NONE, "desk", "0 Try: it", ticked);
    const two = withEdit(one, "desk", "0 Press: it", { was: false, done: false, note: "Where?", seen });
    expect([countEdits(NONE), countEdits(one), countEdits(two)]).toEqual([0, 1, 2]);
    expect(withEdit(two, "desk", "0 Press: it", { was: false, done: false, note: " ", seen })).toEqual(one);
    expect(withEdit(one, "desk", "0 Try: it", { ...ticked, done: false })).toEqual({});
    expect(asked(two, "Europe/Paris")).toEqual({
      zone: "Europe/Paris",
      rows: [{ row: "desk", steps: [{ key: "0 Try: it", done: true, note: "", seen }, { key: "0 Press: it", done: false, note: "Where?", seen }] }],
    });
  });

  test("after a save only what failed is left, and what he went on with meanwhile", () => {
    const sent = withEdit(withEdit(withEdit(NONE, "desk", "a", ticked), "desk", "b", ticked), "other", "a", ticked);
    expect(without(sent, sent, [])).toEqual({});
    expect(without(sent, sent, ["other"])).toEqual({ other: { a: ticked } });
    const since = withEdit(sent, "desk", "b", { ...ticked, note: "And one more thing" });
    expect(without(since, sent, [])).toEqual({ desk: { b: { was: true, done: true, note: "And one more thing", seen } } });
    // He took the tick back while it was being saved, so taking it back is what is left to save.
    expect(without(withEdit(sent, "desk", "b", { ...ticked, done: false }), sent, [])).toEqual({ desk: { b: { was: true, done: false, note: "", seen } } });
  });

  test("after a save with no answer all of it is left, and so is what he puts back, then or later", () => {
    const sent = withEdit(withEdit(NONE, "desk", "a", ticked), "desk", "b", ticked);
    const unsure = { ...ticked, was: null };
    expect(maybeSaved(sent, sent)).toEqual({ desk: { a: unsure, b: unsure } });
    // The tick may be in the file by now, so taking it back has to be sent.
    const back = { ...unsure, done: false };
    expect(maybeSaved(withEdit(sent, "desk", "b", { ...ticked, done: false }), sent)).toEqual({ desk: { a: unsure, b: back } });
    const later = withEdit(maybeSaved(sent, sent), "desk", "b", back);
    expect(later).toEqual({ desk: { a: unsure, b: back } });
    // Once one is answered it is known again.
    expect(without(later, later, [])).toEqual({});
    expect(without(withEdit(later, "desk", "a", back), later, [])).toEqual({ desk: { a: { ...ticked, was: true, done: false } } });
  });
});
