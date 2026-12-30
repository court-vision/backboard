import { expect, spyOn, test } from "bun:test";

import { later } from "../later";
import { testDb } from "./pglite";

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

test("a look that fails is made again until it gets through, waiting longer each time, and then no more", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  const at: number[] = [];
  const look = async () => {
    at.push(performance.now());
    if (at.length < 4) throw new Error("the database is away");
  };
  later("a#4", look, 0, 20);
  await nap(400);
  quiet.mockRestore();
  expect(at).toHaveLength(4); // after 20, 40 and 80 ms
  expect(at[3] - at[2]).toBeGreaterThan(at[1] - at[0]);
});

test("a time further off than a timer can hold does not go off at once", async () => {
  let went = false;
  later("a#3", async () => void (went = true), 2 ** 40);
  await nap(30);
  expect(went).toBe(false);
});

test("a test that takes a new database is not disturbed by a look an earlier one left", async () => {
  let went = false;
  later("a#5", async () => void (went = true), 50);
  await testDb();
  await nap(100);
  expect(went).toBe(false);
});
