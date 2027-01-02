import { beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "../db";
import { designDocVersions, docsByRow, editDesignDoc, fetchedFile, listDesignDocs, MAX_SENT_BYTES, readDesignDoc, sendDesignDoc, shownText } from "../design-docs";
import { MAX_DOC_BYTES } from "../store";
import { testDb } from "./pglite";
import { makeRow } from "./rows";

let db: Db;
beforeAll(async () => {
  db = await testDb();
  await makeRow(db, { id: "exports", title: "Exports" });
  await makeRow(db, { id: "imports", title: "Imports" });
});

const TEXT = "# The design\n\n  Two spaces first, a tab\there, and “quotes”.\n\n---\n\ntitle: not a field\n\n```d2\na -> b\n```\n";
const file = (title: string, text = TEXT, more = "") => `---\ntitle: ${title}\nabout: How it is meant to work\nrow: exports\n${more}---\n\n${text}`;
const send = (text: string, by: string | null = "A thread") => sendDesignDoc(db, text, by);
const fetched = async (id: string) => fetchedFile(await readDesignDoc(db, id));

describe("a doc sent from a shell", () => {
  test("is a new one when it says no version: its id comes from its title, and its text stays as it was", async () => {
    const { doc, made } = await send(file("How an export goes out"));
    expect(made).toBe(true);
    expect(doc).toMatchObject({ id: "how-an-export-goes-out", rowId: "exports", title: "How an export goes out", about: "How it is meant to work", archived: false, version: 1, updatedBy: "A thread" });
    const back = await fetched(doc.id);
    expect(back.split("\n").slice(0, 4)).toEqual(["---", "doc: how-an-export-goes-out", "version: 1", "title: How an export goes out"]);
    expect(back.endsWith(`\n---\n\n${TEXT}`)).toBe(true);
    expect((await send(file("How an export goes out"))).doc.id).toBe("how-an-export-goes-out-2");
  });

  test("is a change of the version it was fetched at, and goes back the way it came", async () => {
    const { doc } = await send(file("Goes back"));
    const again = await send((await fetched(doc.id)).replace("Two spaces", "Three spaces"), "Another thread");
    expect(again).toMatchObject({ made: false, doc: { id: doc.id, version: 2, updatedBy: "Another thread" } });
    expect(again.shown.body).toBe(file("Goes back", TEXT.replace("Two spaces", "Three spaces")));
    expect((await designDocVersions(db, doc.id)).map(({ version, writtenBy }) => [version, writtenBy])).toEqual([[2, "Another thread"], [1, "A thread"]]);
    expect((await readDesignDoc(db, doc.id, 1)).shown.body).toBe(file("Goes back"));
  });

  test("cannot bury what another thread saved", async () => {
    const { doc } = await send(file("Two at once"));
    const mine = await fetched(doc.id);
    await editDesignDoc(db, { doc: doc.id, old: "Two spaces", new: "Theirs" });
    await expect(send(mine.replace("Two spaces", "Mine"))).rejects.toThrow("is at version 2, and your file is a change of version 1");
    await expect(send(file("Two at once", "All new", `doc: ${doc.id}\n`))).rejects.toThrow("is there already, at version 2");
    expect((await readDesignDoc(db, doc.id)).shown.body).toContain("Theirs");
  });

  test("of the largest size can be fetched, changed and sent back", async () => {
    const { doc, shown } = await send(file("Large", "x"));
    await editDesignDoc(db, { doc: doc.id, new: "x".repeat(MAX_DOC_BYTES - Buffer.byteLength(shown.body) - 2) });
    const back = await fetched(doc.id);
    expect(Buffer.byteLength(back)).toBeGreaterThan(MAX_DOC_BYTES);
    expect(Buffer.byteLength(back)).toBeLessThan(MAX_SENT_BYTES);
    expect((await send(back.replace("xxx", "yyy"))).doc.version).toBe(3);
  });

  test("can name its own id", async () => {
    expect((await send(file("A long title that says all of it", TEXT, "doc: short\n"))).doc.id).toBe("short");
    await expect(send(file("Title", TEXT, "doc: Not An Id\n"))).rejects.toThrow("lowercase");
    await expect(send(file("Title", TEXT, "doc: nowhere\nversion: 3\n"))).rejects.toThrow('There is no doc "nowhere"');
  });

  test("is refused in words when something in it is missing", async () => {
    await expect(send("")).rejects.toThrow("Nothing was sent");
    await expect(send("# A design\n\nText")).rejects.toThrow("has to open with its fields");
    await expect(send("---\ntitle: A design\nrow: exports\n---\n\nText")).rejects.toThrow("about");
    await expect(send("---\nabout: A design\nrow: exports\n---\n\nText")).rejects.toThrow("title");
    await expect(send("---\ntitle: A design\nabout: It\n---\n\nText")).rejects.toThrow("row");
    await expect(send(file("A design").replace("row: exports", "row: nowhere"))).rejects.toThrow('The row "nowhere" does not exist');
    await expect(send(file("A design", TEXT, "status: Done\n"))).rejects.toThrow("status");
    await expect(send(file("A design", "x".repeat(MAX_DOC_BYTES)))).rejects.toThrow("Make two of it");
    expect((await listDesignDocs(db, { includeArchived: true })).some(({ title }) => title === "A design")).toBe(false);
  });
});

test("an edit changes its text or a field, moves it to another row, and takes it off the list", async () => {
  const { doc } = await send(file("Moves about"));
  const list = async () => docsByRow(await listDesignDocs(db));
  expect((await list()).get("exports")![0].id).toBe(doc.id);

  await editDesignDoc(db, { doc: doc.id, old: "row: exports", new: "row: imports", by: "A thread" });
  expect((await list()).get("imports")).toMatchObject([{ id: doc.id, version: 2, title: "Moves about" }]);
  expect((await list()).get("exports")!.some(({ id }) => id === doc.id)).toBe(false);

  await editDesignDoc(db, { doc: doc.id, new: "One line more." });
  expect((await readDesignDoc(db, doc.id)).shown.body.endsWith("One line more.")).toBe(true);
  await expect(editDesignDoc(db, { doc: doc.id, old: "not in it", new: "x" })).rejects.toThrow(doc.id);
  await expect(editDesignDoc(db, { doc: doc.id, old: "row: imports", new: "row: nowhere" })).rejects.toThrow("does not exist");

  await editDesignDoc(db, { doc: doc.id, old: "row: imports", new: "row: imports\narchived: true" });
  expect((await list()).has("imports")).toBe(false);
  expect((await readDesignDoc(db, doc.id)).doc).toMatchObject({ archived: true, version: 4 });
});

test("an older version has the title and the line it had then", async () => {
  const { doc } = await send(file("Proposed"));
  await editDesignDoc(db, { doc: doc.id, old: "title: Proposed\nabout: How it is meant to work", new: 'title: "Turned down: too slow"\nabout: Replaced by another one' });
  expect((await readDesignDoc(db, doc.id, 1)).shown).toMatchObject({ title: "Proposed", about: "How it is meant to work" });
  const { doc: newest, shown } = await readDesignDoc(db, doc.id);
  expect(shown).toMatchObject({ title: "Turned down: too slow", about: "Replaced by another one" });
  expect(newest).toMatchObject({ title: shown.title, about: shown.about });
});

test("the screen leaves out the fields, and a first heading that only says the title again", () => {
  expect(shownText(file("The design"), "The design")).toBe(TEXT.slice(TEXT.indexOf("\n")).trim());
  expect(shownText(file("The design", "# The design ##\nText"), "The design")).toBe("Text");
  expect(shownText(file("Why C#", "# Why C#\nText"), "Why C#")).toBe("Text");
  expect(shownText(file("Why C", "# Why C#\nText"), "Why C")).toBe("# Why C#\nText");
  expect(shownText(file("Another title"), "Another title")).toBe(TEXT.trim());
  expect(shownText(file("The design", "## The design\n\nText"), "The design")).toBe("## The design\n\nText");
});
