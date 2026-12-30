import { beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "../db";
import { follow, textMark } from "../live";
import { parseQuery } from "../search";
import { search, searchText, textUpdates } from "../search-text";
import { editFile, ownerMove, saveSteps } from "../store";
import { testDb } from "./pglite";
import { makeRow, setField, writeDoc } from "./rows";

let db: Db;
beforeAll(async () => {
  db = await testDb();
  await makeRow(db, { id: "top", title: "Top row", doc: "## Plan\n- [ ] **Press:** Turn the [key](https://example.com/key)" });
  await makeRow(db, { id: "under", title: "Row under it", parentId: "top", doc: "See [the notes](https://example.com/notes).\n\n## Plan\n- [ ] Pick a zebra" });
  await makeRow(db, { id: "other", title: "Another row" });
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
    expect(text[0].pieces).toEqual([{ label: "On you", text: "Turn the key", source: "Turn the [key](https://example.com/key)", under: "Plan", place: { part: "plan", at: 1 } }]);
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

    await editFile(db, { row: "under", old: "zebra", new: "giraffe" });
    expect(await sent(have)).toEqual(["under"]);
    // A row under a renamed one shows the name too.
    await setField(db, "top", "title", "Top row, renamed");
    expect(await sent(have)).toEqual(["top", "under"]);
    expect(await sent({ ...(await stamps()), other: 7, toString: "x" })).toEqual(["other"]);
  });

  test("a search finds what was just written, and no longer what was taken out", async () => {
    expect(await found("giraffe")).toEqual(["under"]);
    await editFile(db, { row: "under", old: "giraffe", new: "llama" });
    expect(await found("giraffe")).toEqual([]);
    expect(await found("llama")).toEqual(["under"]);
    await saveSteps(db, { row: "top", changes: [{ key: "0 **Press:** Turn the [key](https://example.com/key)", done: true, note: "It was a llama." }], by: "sam", day: "2026-12-30" });
    expect((await search(db, parseQuery("key")!))[0].passages[0].label).toBe("Plan, done");
    expect(await found("llama")).toEqual(["top", "under"]);
    // Why a pull request is held up is on the screen, so it is found too. What went well is not.
    await db.query(`insert into chain_steps (row_id, key, position, repo, pr, state, note) values ('other', 'api', 1, 'acme/api', 7, 'blocked', 'CI: failed: ostrich'), ('other', 'web', 2, 'acme/web', 8, 'done', 'ostrich')`);
    expect((await search(db, parseQuery("ostrich")!)).map(({ row, passages }) => [row.id, passages.map(({ text }) => text)])).toEqual([["other", ["acme/api#7 · CI: failed: ostrich"]]]);
    // The word that says what a step asks is not one of its words.
    expect(await found("press")).toEqual([]);
  });
});

test("a text is of the version its stamp says, also when a slower reading ends in the middle of it", async () => {
  const real = await testDb();
  for (const id of ["a", "b"]) {
    await makeRow(real, { id, title: `Row ${id}`, doc: "The first text." });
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
  await writeDoc(real, "a", "The second text.");
  hold = false;
  await searchText(slow);
  hold = true;
  await writeDoc(real, "b", "The second text.");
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
    await makeRow(db, { id: "new", title: "New row", doc: "## Plan\n- [ ] Try: it\n- [ ] More" });
    await setField(db, "new", "status", "In progress");
    await editFile(db, { row: "new", new: "Another." });
    const tick = { row: "new", changes: [{ key: "0 Try: it", done: true, note: "" }], by: "sam", day: "2026-12-30" };
    await saveSteps(db, tick);
    await ownerMove(db, { row: "new", move: "done", seen: 4, by: "sam" });
    expect(heard).toEqual(Array(5).fill("text new"));
    expect(textMark()).not.toBe(before);

    const after = textMark();
    await saveSteps(db, tick);
    await ownerMove(db, { row: "new", move: "done", seen: 5, by: "sam" });
    await expect(editFile(db, { row: "new", old: "not there", new: "x" })).rejects.toThrow();
    stop();
    expect(heard).toHaveLength(5);
    expect(textMark()).toBe(after);
  });
});
