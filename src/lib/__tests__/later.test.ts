import { expect, test } from "bun:test";

import { later } from "../later";

const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("one look for all the reports about a pull request in that moment, and one more for a later report", async () => {
  const seen: string[] = [];
  const look = (word: string) => async () => void seen.push(word);
  later("a#1", look("first"), 20);
  later("a#1", look("second"), 20);
  later("a#2", look("other"), 20);
  expect(seen).toEqual([]);
  await nap(60);
  expect(seen.sort()).toEqual(["other", "second"]);
  later("a#1", look("third"), 5);
  await nap(40);
  expect(seen).toContain("third");
});

test("a time further off than a timer can hold does not go off at once", async () => {
  let went = false;
  later("a#3", async () => void (went = true), 2 ** 40);
  await nap(30);
  expect(went).toBe(false);
});
