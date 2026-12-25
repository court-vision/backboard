import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import { parseQuery, type RowText } from "../search";
import type { TextAnswer } from "../search-text";
import { catchUp, currentIndex, lookAgain, watchIndex } from "../text-copy";

const text = (id: string, line: string): RowText => ({
  row: { id, title: `Row ${id}`, status: "In progress", onYou: 0, updatedAt: "2026-12-22T00:00:00.000Z" },
  above: [],
  archived: false,
  pieces: [{ label: "Doc", text: line, under: "", place: { part: "doc", at: 1 } }],
});
const found = (words: string) => currentIndex()?.search(parseQuery(words)!).map(({ row }) => row.id);

/** What the screen says it has, for each time it asked. */
let asked: Record<string, string>[] = [];
let answers: (() => TextAnswer | Promise<TextAnswer>)[] = [];
const fetched = spyOn(globalThis, "fetch");

beforeEach(() => {
  asked = [];
  fetched.mockImplementation((async (_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).have);
    const answer = answers.shift();
    return answer ? Response.json(await answer()) : new Response("Sign in first.", { status: 401 });
  }) as unknown as typeof fetch);
});
afterEach(() => fetched.mockReset());

// The copy belongs to the tab, so these go on from one another.

test("there is no copy until the text is here, and a try that fails leaves it so", async () => {
  expect(currentIndex()).toBeNull();
  await catchUp("p-0");
  expect(asked).toEqual([{}]);
  expect(currentIndex()).toBeNull();

  let told = 0;
  const stop = watchIndex(() => (told += 1));
  answers = [() => ({ mark: "p-0", rows: [{ id: "a", stamp: "a1", text: text("a", "a zebra") }, { id: "b", stamp: "b1", text: text("b", "a zebra too") }] })];
  await catchUp("p-0");
  expect(found("zebra")).toEqual(["a", "b"]);
  expect(told).toBe(1);
  stop();
});

test("the server is asked only when it told of something newer, and sends only what changed", async () => {
  await catchUp("p-0");
  expect(asked).toEqual([]);

  // b was written, a is gone, c is new and first in the list.
  answers = [() => ({ mark: "p-2", rows: [{ id: "c", stamp: "c1", text: text("c", "a zebra") }, { id: "b", stamp: "b1" }] })];
  await catchUp("p-2");
  expect(asked).toEqual([{ a: "a1", b: "b1" }]);
  expect(found("zebra")).toEqual(["c", "b"]);
});

test("what is told while the text is on its way is asked for after it, once", async () => {
  let arrive = () => {};
  const way = new Promise<void>((resolve) => (arrive = resolve));
  answers = [
    async () => {
      await way;
      return { mark: "p-3", rows: [{ id: "b", stamp: "b2", text: text("b", "a llama") }] };
    },
    () => ({ mark: "p-5", rows: [{ id: "b", stamp: "b3", text: text("b", "a giraffe") }] }),
  ];
  const first = catchUp("p-3");
  await catchUp("p-4");
  await catchUp("p-5");
  arrive();
  await first;
  expect(asked).toEqual([{ c: "c1", b: "b1" }, { b: "b2" }]);
  expect(found("giraffe")).toEqual(["b"]);
  expect(found("llama")).toEqual([]);
});

test("a copy that cannot be brought up to date stays, and the next change is asked for again", async () => {
  await catchUp("p-6");
  expect(found("giraffe")).toEqual(["b"]);
  answers = [() => ({ mark: "p-7", rows: [{ id: "b", stamp: "b4", text: text("b", "a heron") }] })];
  await catchUp("p-7");
  expect(asked).toHaveLength(2);
  expect(found("heron")).toEqual(["b"]);
});

test("the text is asked for again without a word from the server when a time has come, once", async () => {
  answers = [() => ({ mark: "p-7", rows: [{ id: "b", stamp: "b5", text: text("b", "a stork") }] })];
  await lookAgain();
  expect(asked).toEqual([{ b: "b4" }]);
  expect(found("stork")).toEqual(["b"]);
  await catchUp("p-7");
  expect(asked).toHaveLength(1);

  // One that fails is made good by the next word, also when that says nothing new.
  await lookAgain();
  expect(found("stork")).toEqual(["b"]);
  answers = [() => ({ mark: "p-7", rows: [{ id: "b", stamp: "b6", text: text("b", "a crane") }] })];
  await catchUp("p-7");
  expect(found("crane")).toEqual(["b"]);
});

test("a time that comes while an answer is on its way is asked for after it, once", async () => {
  let arrive = () => {};
  const way = new Promise<void>((resolve) => (arrive = resolve));
  answers = [
    async () => {
      await way;
      return { mark: "p-8", rows: [{ id: "b", stamp: "b7", text: text("b", "a finch") }] };
    },
    () => ({ mark: "p-8", rows: [{ id: "b", stamp: "b8", text: text("b", "a wren") }] }),
  ];
  const first = catchUp("p-8");
  await lookAgain();
  arrive();
  await first;
  expect(asked).toEqual([{ b: "b6" }, { b: "b7" }]);
  expect(found("wren")).toEqual(["b"]);
});
