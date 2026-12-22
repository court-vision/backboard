import { expect, spyOn, test } from "bun:test";

import { announce, follow } from "../live";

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
