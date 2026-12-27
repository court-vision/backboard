import { beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "../db";
import { follow, textMark } from "../live";
import { parseQuery } from "../search";
import { search, searchText, textUpdates } from "../search-text";
import { editDoc, ownerMove, setRow, writeDoc } from "../store";
import { testDb } from "./pglite";

let db: Db;
beforeAll(async () => {
  db = await testDb();
  await setRow(db, { id: "top", title: "Top row", onYou: ["Press: Turn the key"] });
  await setRow(db, { id: "under", title: "Row under it", parent: "top" });
  await setRow(db, { id: "other", title: "Another row" });
  await writeDoc(db, { row: "under", body: "See [the notes](https://example.com/notes).\n\n## Plan\n- [ ] Pick a zebra" });
});

const stamps = async () => Object.fromEntries((await searchText(db)).map(({ stamp, text }) => [text.row.id, stamp]));
/** The rows whose text a screen is sent when it has these stamps. */
const sent = async (have: Record<string, unknown>) => textUpdates(await searchText(db), have).flatMap(({ id, text }) => (text ? [id] : []));
const found = async (words: string) => (await search(db, parseQuery(words)!)).map(({ row }) => row.id);

describe("the text of the rows", () => {
  test("has every row in the order of the list, with the rows above it and what it says", async () => {
    const text = (await searchText(db)).map((each) => each.text);
    expect(text.map(({ row }) => row.id)).toEqual(["top", "under", "other"]);
    expect(text[0].row).toMatchObject({ title: "Top row", onYou: 1 });
    expect(text[0].pieces).toEqual([{ label: "On you", text: "Turn the key", under: "", place: { part: "on-you", at: 0 } }]);
    expect(text[1].above).toEqual([{ id: "top", title: "Top row" }]);
    expect(text[1].pieces).toEqual([
      { label: "Plan, not done", text: "Pick a zebra", source: "- [ ] Pick a zebra", under: "Plan", place: { part: "plan", at: 1 } },
      { label: "Doc", text: "See the notes.", source: "See [the notes](https://example.com/notes).", under: "", place: { part: "doc", at: 1 } },
    ]);
  });

  test("a screen is sent only the rows it does not have, and is told of every row there is", async () => {
    expect(await sent({})).toEqual(["top", "under", "other"]);
    const have = await stamps();
    expect(await sent(have)).toEqual([]);
    expect(textUpdates(await searchText(db), have).map(({ id }) => id)).toEqual(["top", "under", "other"]);

    await editDoc(db, { row: "under", old: "zebra", new: "giraffe" });
    expect(await sent(have)).toEqual(["under"]);
    // A row under a renamed one shows the name too.
    await setRow(db, { row: "top", title: "Top row, renamed" });
    expect(await sent(have)).toEqual(["top", "under"]);
    expect(await sent({ ...(await stamps()), other: 7, toString: "x" })).toEqual(["other"]);
  });

  test("a search finds what was just written, and no longer what was taken out", async () => {
    expect(await found("giraffe")).toEqual(["under"]);
    await editDoc(db, { row: "under", old: "giraffe", new: "llama" });
    expect(await found("giraffe")).toEqual([]);
    expect(await found("llama")).toEqual(["under"]);
    await ownerMove(db, { row: "top", move: "tick", line: "Press: Turn the key", by: "james" });
    expect((await search(db, parseQuery("key")!))[0].passages[0].label).toBe("Ticked off");
  });
});

test("a text is of the version its stamp says, also when a slower reading ends in the middle of it", async () => {
  const real = await testDb();
  for (const id of ["a", "b"]) {
    await setRow(real, { id, title: `Row ${id}` });
    await writeDoc(real, { row: id, body: "The first text." });
  }
  // A database that holds back the docs asked of it, until each is let go.
  let hold = true;
  const letGo: (() => void)[] = [];
  const slow: Db = {
    ...real,
    async query<T>(text: string, params?: unknown[]) {
      const answer = await real.query<T>(text, params);
      if (hold && text.includes("d.body")) await new Promise<void>((resolve) => letGo.push(resolve));
      return answer;
    },
  };
  const reading = async () => {
    const waiting = letGo.length;
    const text = searchText(slow);
    while (letGo.length === waiting) await new Promise((resolve) => setTimeout(resolve));
    return { text, end: letGo[waiting] };
  };

  const older = await reading();
  await writeDoc(real, { row: "a", body: "The second text." });
  hold = false;
  await searchText(slow);
  hold = true;
  await writeDoc(real, { row: "b", body: "The second text." });
  const newer = await reading();
  older.end();
  await older.text;
  newer.end();
  expect((await newer.text).map(({ text }) => text.pieces[0].text)).toEqual(["The second text.", "The second text."]);
});

describe("telling the screens that the text changed", () => {
  test("every write of a row or a doc is told once it can be read, and one that changed nothing is not", async () => {
    const heard: string[] = [];
    const stop = follow((row, change) => heard.push(`${change} ${row}`));
    const before = textMark();
    await setRow(db, { id: "new", title: "New row" });
    await setRow(db, { row: "new", status: "In progress" });
    await writeDoc(db, { row: "new", body: "One line." });
    await editDoc(db, { row: "new", new: "Another." });
    await ownerMove(db, { row: "new", move: "done", by: "james" });
    expect(heard).toEqual(Array(5).fill("text new"));
    expect(textMark()).not.toBe(before);

    const after = textMark();
    await ownerMove(db, { row: "new", move: "done", by: "james" });
    await expect(editDoc(db, { row: "new", old: "not there", new: "x" })).rejects.toThrow();
    stop();
    expect(heard).toHaveLength(5);
    expect(textMark()).toBe(after);
  });
});
