import { expect, spyOn, test } from "bun:test";

import { announce, announceText, follow, holdOpen, liveMark, textMark } from "../live";

test("every follower is told, one that breaks stops nobody, and one that left hears nothing", () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const heard: string[] = [];
  const stops = [
    follow(() => {
      throw new Error("its connection broke");
    }),
    follow((row) => heard.push(`a ${row}`)),
    follow((row) => heard.push(`b ${row}`)),
  ];
  announce("work");
  stops[1]();
  announce("other");
  stops.forEach((stop) => stop());
  announce("nobody");
  expect(heard).toEqual(["a work", "b work", "b other"]);
  expect(quiet).toHaveBeenCalledTimes(2);
  quiet.mockRestore();
});

test("the mark changes with every move, and with nothing else", () => {
  const before = liveMark();
  expect(liveMark()).toBe(before);
  announce("work");
  const after = liveMark();
  expect(after).not.toBe(before);
  follow(() => {})();
  expect(liveMark()).toBe(after);
});

test("a write of a row is told as such, and moves only the mark of the text; a chain's move moves both", () => {
  const heard: string[] = [];
  const stop = follow((row, change) => heard.push(`${change} ${row}`));
  const [moves, writes] = [liveMark(), textMark()];
  announceText("work");
  expect(liveMark()).toBe(moves);
  expect(textMark()).not.toBe(writes);
  const written = textMark();
  announce("work");
  stop();
  expect(liveMark()).not.toBe(moves);
  expect(textMark()).not.toBe(written);
  expect(heard).toEqual(["text work", "chain work"]);
});

test("an open connection is ended when the process is asked to stop, one already closed is not, and one that comes after is ended at once", async () => {
  const ended: string[] = [];
  const letGo = holdOpen(() => ended.push("closed"));
  holdOpen(() => ended.push("open"));
  letGo();
  process.emit("SIGTERM");
  expect(ended).toEqual(["open"]);
  holdOpen(() => ended.push("late"));
  await Promise.resolve();
  expect(ended).toEqual(["open", "late"]);
});
