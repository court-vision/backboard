import { beforeEach, describe, expect, test } from "bun:test";

import type { Db } from "../db";
import { migrate } from "../db";
import { docAt, editFile, innerFirst, listRows, ownerMove, ownerSaves, readRow, saveSteps, writeFile } from "../store";
import { UserError } from "../user-error";
import { testDb } from "./pglite";
import { makeRow, setField, writeDoc } from "./rows";

let db: Db;
beforeEach(async () => {
  db = await testDb();
});

const ids = async () => (await listRows(db)).map((r) => `${"  ".repeat(r.depth)}${r.id}`);
const titled = (title: string, more = "") => `---\ntitle: ${title}\n${more}---\n`;
const make = (title: string, more = "") => writeFile(db, { body: titled(title, more) });
const row = async (id: string) => (await readRow(db, id)).row;

describe("rows", () => {
  test("a new row gets an id from its title and lands last among its siblings", async () => {
    const a = await make("One trigger runner");
    expect(a.before).toBeNull();
    expect(a.row).toMatchObject({ id: "one-trigger-runner", status: "Not started", onYou: [] });
    expect(a.doc).toMatchObject({ version: 1, made: "thread", body: "---\ntitle: One trigger runner\nstatus: Not started\nwaiting_on:\nthread:\nparent:\n---\n" });

    await make("The cron-runner revamp", "parent: one-trigger-runner\n");
    await make("Find & fix loops elsewhere!", "parent: one-trigger-runner\n");
    await make("Other work");
    expect(await ids()).toEqual([
      "one-trigger-runner",
      "  the-cron-runner-revamp",
      "  find-fix-loops-elsewhere",
      "other-work",
    ]);
  });

  test("a second row with the same title gets a numbered id, and a chosen id is kept", async () => {
    await make("Audit");
    expect((await make("Audit")).row.id).toBe("audit-2");
    expect((await make("Audit")).row.id).toBe("audit-3");
    expect((await writeFile(db, { row: "perf-audit", body: titled("Audit") })).row.id).toBe("perf-audit");
    await expect(writeFile(db, { row: "Has Spaces", body: titled("Bad") })).rejects.toThrow(UserError);
  });

  test("the list says what the newest version of each file says", async () => {
    await makeRow(db, { id: "loops", title: "Loops", status: "On you", waitingOn: "the first night", threadUrl: "https://example.com/t", doc: "## Plan\n- [x] Read\n- [ ] Decide: Keep the five loops?\n  - Or move them." });
    expect(await row("loops")).toMatchObject({
      title: "Loops",
      status: "On you",
      waitingOn: "the first night",
      threadUrl: "https://example.com/t",
      parentId: null,
      archived: false,
      onYou: [{ key: "0 Decide: Keep the five loops?", text: "Decide: Keep the five loops?", under: "- Or move them." }],
    });
    expect((await listRows(db))[0]).toMatchObject({ version: 1, planDone: 1, planTotal: 2 });

    await editFile(db, { row: "loops", old: "status: On you\nwaiting_on: the first night\n", new: "status: In progress\nwaiting_on:\n", by: "Fix loops" });
    await editFile(db, { row: "loops", old: "- [ ] Decide", new: "- [x] Decide" });
    expect(await row("loops")).toMatchObject({ status: "In progress", waitingOn: null, onYou: [], title: "Loops", updatedBy: "Fix loops" });
    expect((await listRows(db))[0]).toMatchObject({ version: 3, planDone: 2, planTotal: 2 });
  });

  test("a row can move under another row, but never under itself or its own rows", async () => {
    await make("Top");
    await make("Mid", "parent: top\n");
    await make("Leaf", "parent: mid\n");
    await make("Other");

    await expect(setField(db, "top", "parent", "leaf")).rejects.toThrow("cannot be moved under itself");
    await expect(setField(db, "top", "parent", "top")).rejects.toThrow("cannot be moved under itself");
    await expect(setField(db, "top", "parent", "nope")).rejects.toThrow('The parent row "nope" does not exist');
    expect((await readRow(db, "top")).doc.version).toBe(1);

    await setField(db, "mid", "parent", "other");
    expect(await ids()).toEqual(["top", "other", "  mid", "    leaf"]);
    await setField(db, "leaf", "parent", "");
    expect(await ids()).toEqual(["top", "other", "  mid", "leaf"]);
  });

  test("after places a row among its siblings, and an empty one puts it first", async () => {
    for (const title of ["a", "b", "c"]) await make(title);
    const place = async (id: string, after: string) => writeFile(db, { row: id, body: "", after, ifVersion: (await readRow(db, id)).doc.version });
    await place("c", "");
    expect(await ids()).toEqual(["c", "a", "b"]);
    await place("c", "a");
    expect(await ids()).toEqual(["a", "c", "b"]);
    await place("a", "b");
    expect(await ids()).toEqual(["c", "b", "a"]);
    await writeFile(db, { body: titled("d"), after: "c" });
    expect(await ids()).toEqual(["c", "d", "b", "a"]);
    await expect(place("a", "missing")).rejects.toThrow("not a row beside this one");
  });

  test("an archived row leaves the list with everything under it", async () => {
    await make("Top");
    await make("Child", "parent: top\n");
    await make("Stays");
    await setField(db, "top", "archived", "true");
    expect(await ids()).toEqual(["stays"]);
    expect((await listRows(db, { includeArchived: true })).map((r) => r.id)).toEqual(["top", "child", "stays"]);
    await editFile(db, { row: "top", old: "archived: true\n", new: "" });
    expect(await ids()).toEqual(["top", "  child", "stays"]);
  });

  test("placing rows after the same sibling, however many times, keeps the newest right after it", async () => {
    await make("anchor");
    await make("last");
    const expected = ["anchor", "last"];
    // Each placement halves the gap after the anchor. Past about fifty there is no number left between
    // the two, and the siblings have to be spaced out again for the order to hold.
    for (let n = 1; n <= 70; n += 1) {
      await writeFile(db, { row: `n${n}`, body: titled(`Row ${n}`), after: "anchor" });
      expected.splice(1, 0, `n${n}`);
    }
    expect(await ids()).toEqual(expected);
    const positions = (await listRows(db)).map((row) => row.position);
    expect(new Set(positions).size).toBe(positions.length);

    // Moving an existing row to the same spot goes through the same path.
    await writeFile(db, { row: "last", body: "", ifVersion: 1, after: "anchor" });
    expect((await ids()).slice(0, 3)).toEqual(["anchor", "last", "n70"]);
  });

  test("two rows made at the same moment from one title each get their own id", async () => {
    const made = await Promise.all([make("Same title"), make("Same title")]);
    expect(made.map((result) => result.row.id).sort()).toEqual(["same-title", "same-title-2"]);
  });

  test("a change waits its turn before it looks at the tree", async () => {
    // Two moves at once must not each check for a loop against the tree as it was. The proof that they
    // cannot is that the tree lock is the first thing a change takes; on Postgres the second one waits there.
    const seen: string[] = [];
    const watched: Db = {
      query: (text, params) => db.query(text, params),
      tx: (fn) =>
        db.tx((sql) => {
          seen.push("begin");
          return fn({
            query: (text, params) => {
              seen.push(text);
              return sql.query(text, params);
            },
          });
        }),
    };
    await writeFile(watched, { body: titled("A") });
    await writeFile(watched, { row: "b", body: titled("B") + "## Plan\n- [ ] Try: it" });
    await editFile(watched, { row: "a", old: "parent:", new: "parent: b" });
    await saveSteps(watched, { row: "b", changes: [{ key: "0 Try: it", done: true, note: "" }], by: "wemby", day: "2026-12-30" });
    await ownerMove(watched, { row: "a", move: "done", seen: 2, by: "wemby" });
    const first = seen.flatMap((text, index) => (text === "begin" ? [seen[index + 1]] : []));
    expect(first).toHaveLength(5);
    for (const text of first) expect(text).toContain("pg_advisory_xact_lock");
  });

  test("a loop in stored rows cannot hang a read or a move", async () => {
    await make("x");
    await make("y", "parent: x\n");
    await make("z");
    // A save refuses this, so damage the data directly, as a bug or a hand edit could.
    await db.query(`update rows set parent_id = 'y' where id = 'x'`);
    await expect(readRow(db, "x")).rejects.toThrow("form a loop");
    await expect(readRow(db, "y")).rejects.toThrow("form a loop");
    // A move near the loop still ends, and a row outside it still reads.
    await editFile(db, { row: "z", old: "parent:", new: "parent: x" });
    expect((await readRow(db, "z").catch((error: Error) => error.message)) as unknown).toBe('The rows above "z" form a loop.');
    await editFile(db, { row: "z", old: "parent: x", new: "parent:" });
    expect((await readRow(db, "z")).row.parentId).toBeNull();
  });
});

describe("a thread's changes to a file", () => {
  test("write keeps every version, and the fields it leaves out", async () => {
    await makeRow(db, { id: "runner", title: "Runner", status: "In progress", doc: "One." });
    const second = await writeFile(db, { row: "runner", ifVersion: 1, body: "---\nstatus: In review\n---\n\n## Plan\n- [x] bus\n- [ ] due times", by: "t1" });
    expect(second.doc).toMatchObject({ version: 2, planDone: 1, planTotal: 2, writtenBy: "t1" });
    expect(second.row).toMatchObject({ title: "Runner", status: "In review" });
    expect(second.before?.body).toContain("One.");
    // A thread from before a row was a file sends the doc alone.
    const third = await writeFile(db, { row: "runner", ifVersion: 2, body: "Only words." });
    expect(third.doc.body).toBe("---\ntitle: Runner\nstatus: In review\nwaiting_on:\nthread:\nparent:\n---\n\nOnly words.");
    expect((await docAt(db, "runner", 1))?.body).toEndWith("---\n\nOne.");
  });

  test("a write has to name the version it read, so nobody's save is buried", async () => {
    await makeRow(db, { id: "runner", title: "Runner" });
    await writeDoc(db, "runner", "two");
    await expect(writeFile(db, { row: "runner", body: "three" })).rejects.toThrow("is there already, at version 2. Read it");
    await expect(writeFile(db, { row: "runner", body: "three", ifVersion: 1 })).rejects.toThrow("is at version 2, not 1");
    await expect(writeFile(db, { row: "runer", body: titled("Runner"), ifVersion: 2 })).rejects.toThrow('The row "runer" does not exist');
    await expect(writeFile(db, { row: "runer", body: "x" })).rejects.toThrow("A new row needs a title");
    await expect(writeFile(db, { row: "runner", body: "x".repeat(400_001), ifVersion: 2 })).rejects.toThrow("over 400 KB");
    expect(await ids()).toEqual(["runner"]);
  });

  test("edit replaces one exact piece of text", async () => {
    await makeRow(db, { id: "runner", title: "Runner", doc: "## Plan\n- [ ] bus\n- [ ] due times\n" });
    const ticked = await editFile(db, { row: "runner", old: "- [ ] bus", new: "- [x] bus", by: "revamp" });
    expect(ticked.doc.version).toBe(2);
    expect(ticked.doc.body).toEndWith("---\n\n## Plan\n- [x] bus\n- [ ] due times\n");
    expect([ticked.doc.planDone, ticked.doc.planTotal]).toEqual([1, 2]);

    const added = await editFile(db, { row: "runner", old: "- [ ] due times\n", new: "- [ ] due times\n- [ ] pre-game per team\n" });
    expect(added.doc.planTotal).toBe(3);

    await expect(editFile(db, { row: "runner", old: "- [ ] missing", new: "x" })).rejects.toThrow("was not found");
    await expect(editFile(db, { row: "runner", old: "- [ ] ", new: "x" })).rejects.toThrow("2 times");
    await expect(editFile(db, { row: "runner", old: "- [x] bus", new: "- [x] bus" })).rejects.toThrow("nothing would change");
    await expect(editFile(db, { row: "runner", old: "title: Runner", new: "title:" })).rejects.toThrow("title is empty");
    await expect(editFile(db, { row: "nope", new: "x" })).rejects.toThrow('The row "nope" does not exist');
    // A replacement is taken as written, not as a pattern.
    const literal = await editFile(db, { row: "runner", old: "- [x] bus", new: "- [x] bus costs $1 & $& more" });
    expect(literal.doc.body).toContain("- [x] bus costs $1 & $& more");
  });

  test("edit with no old text adds to the end, and starts the doc when there is none", async () => {
    await makeRow(db, { id: "runner", title: "Runner" });
    expect((await editFile(db, { row: "runner", new: "## Notes\nFirst." })).doc.body).toEndWith("parent:\n---\n\n## Notes\nFirst.");
    expect((await editFile(db, { row: "runner", new: "Second." })).doc.body).toEndWith("---\n\n## Notes\nFirst.\n\nSecond.");
    await expect(editFile(db, { row: "runner", new: "  " })).rejects.toThrow("nothing to add");
  });

  test("read returns the row, its file, the files above it top first, and the rows under it", async () => {
    await makeRow(db, { id: "top", title: "One trigger runner", doc: "## Rules\nThe time is the trigger." });
    await makeRow(db, { id: "mid", title: "Loops", parentId: "top", doc: "## Plan\n- [ ] pre-game" });
    await makeRow(db, { id: "leaf", title: "Pre-game", parentId: "mid" });
    await makeRow(db, { id: "hidden", title: "Hidden", parentId: "mid", archived: true });

    const read = await readRow(db, "leaf");
    expect(read.row.id).toBe("leaf");
    expect(read.above.map((a) => a.row.id)).toEqual(["top", "mid"]);
    expect(read.above[0].doc.body).toContain("The time is the trigger.");
    expect(read.children).toEqual([]);

    const middle = await readRow(db, "mid");
    expect(middle.above.map((a) => a.row.id)).toEqual(["top"]);
    expect(middle.children.map((c) => c.id)).toEqual(["leaf"]);
    expect(middle.doc.planTotal).toBe(1);

    await expect(readRow(db, "nope")).rejects.toThrow('There is no row "nope"');
  });
});

describe("what the owner saves from the screen", () => {
  const PLAN = "## Plan\n- [x] Build the desk\n- [ ] Try: it on a test team\n- [ ] Decide: rows 7 and 8?\n";
  const desk = (doc = PLAN, more: Partial<Parameters<typeof makeRow>[1]> = {}) => makeRow(db, { id: "desk", title: "Desk", status: "On you", waitingOn: "his look", doc, ...more });
  const save = (...changes: [key: string, done: boolean, note?: string][]) =>
    saveSteps(db, { row: "desk", changes: changes.map(([key, done, note = ""]) => ({ key, done, note })), by: "wemby", day: "2026-12-30" });
  const move = async (what: "done" | "undo", seen?: number) => ownerMove(db, { row: "desk", move: what, seen: seen ?? (await readRow(db, "desk")).doc.version, by: "wemby" });
  const doc = async () => (await readRow(db, "desk")).doc;

  test("ticks and notes on several steps are one new version, and only those lines change", async () => {
    const first = (await desk("## Plan\n- [ ] Try: it on a test team\n- [ ] Decide: rows 7 and 8?\n- [ ] Ship it")).doc;
    expect(await save(["0 Try: it on a test team", true], ["0 Decide: rows 7 and 8?", false, "Which one is 8?"])).toMatchObject({ missed: [], finished: false });
    const now = await doc();
    expect(now).toMatchObject({ version: 2, made: "owner", writtenBy: "wemby (on the screen)" });
    expect(now.body).toBe(first.body.replace("- [ ] Try", "- [x] Try").replace("7 and 8?\n", "7 and 8?\n  - **wemby, 2026-12-30:** Which one is 8?\n"));
    // A question he has only asked about is still on him.
    expect(await row("desk")).toMatchObject({ status: "On you", onYou: [{ text: "Decide: rows 7 and 8?" }] });
  });

  test("the last step that was open makes the row Done, whoever the others were by", async () => {
    await desk();
    expect((await save(["0 Try: it on a test team", true])).finished).toBe(false);
    const last = await save(["0 Decide: rows 7 and 8?", true, "Both."]);
    expect(last.finished).toBe(true);
    expect(await row("desk")).toMatchObject({ status: "Done", waitingOn: null, onYou: [] });
    expect((await doc()).version).toBe(3);
  });

  test("with a thread's step left, a row that was on him says that he answered, and any other status stays", async () => {
    await desk(`${PLAN}- [ ] Ship it`);
    await save(["0 Try: it on a test team", true], ["0 Decide: rows 7 and 8?", true]);
    expect(await row("desk")).toMatchObject({ status: "Answered", waitingOn: "his look" });
    // A tick he takes back puts it on him again.
    await save(["0 Decide: rows 7 and 8?", false]);
    expect((await row("desk")).status).toBe("On you");

    await setField(db, "desk", "status", "In review");
    await save(["0 Decide: rows 7 and 8?", true]);
    expect((await row("desk")).status).toBe("In review");
  });

  test("a row is not done while a row under it or its merge chain is not", async () => {
    await desk();
    await makeRow(db, { id: "under", title: "Under it", status: "In progress", parentId: "desk" });
    const both: Parameters<typeof save> = [["0 Try: it on a test team", true], ["0 Decide: rows 7 and 8?", true]];
    expect((await save(...both)).finished).toBe(false);
    expect((await row("desk")).status).toBe("Answered");

    await move("undo");
    await setField(db, "under", "status", "Done");
    await makeRow(db, { id: "deeper", title: "Under that", status: "In progress", parentId: "under" });
    expect((await save(...both)).finished).toBe(false);
    await move("undo");
    await setField(db, "deeper", "status", "Done");
    await db.query(`insert into chain_steps (row_id, key, position, repo, pr, state) values ('desk', 'api', 1, 'acme/api', 1, 'pending')`);
    expect((await save(...both)).finished).toBe(false);
    await move("undo");
    await db.query(`update chain_steps set state = 'done'`);
    expect((await save(...both)).finished).toBe(true);
  });

  test("ticks on a row and on one under it, saved together, finish both, whichever he ticked first", async () => {
    await desk("## Plan\n- [ ] Try: it");
    await makeRow(db, { id: "under", title: "Under it", parentId: "desk", doc: "## Plan\n- [ ] Try: it" });
    await makeRow(db, { id: "other", title: "Another" });
    const rows = [{ row: "desk" }, { row: "gone" }, { row: "under" }, { row: "other" }];
    expect((await innerFirst(db, rows)).map(({ row }) => row)).toEqual(["other", "under", "desk", "gone"]);
    for (const { row: id } of await innerFirst(db, rows.filter(({ row }) => ["desk", "under"].includes(row)))) {
      await saveSteps(db, { row: id, changes: [{ key: "0 Try: it", done: true, note: "" }], by: "wemby", day: "2026-12-30" });
    }
    expect([(await row("desk")).status, (await row("under")).status]).toEqual(["Done", "Done"]);
  });

  test("a note alone never finishes a row", async () => {
    await desk("## Plan\n- [x] Try: it", { status: "In review" });
    expect((await save(["0 Try: it", true, "It was slow."])).finished).toBe(false);
    expect((await row("desk")).status).toBe("In review");
    // And one on a row that is Done leaves it so, with a chore still open.
    await writeFile(db, { row: "desk", ifVersion: 2, body: "---\nstatus: Done\n---\n\n## Plan\n- [ ] Try: it" });
    await save(["0 Try: it", false, "Later."]);
    expect((await row("desk")).status).toBe("Done");
  });

  test("a step that a thread changed since is left alone and comes back, and the others are saved", async () => {
    await desk();
    await editFile(db, { row: "desk", old: "rows 7 and 8?", new: "rows 7, 8 and 9?" });
    const saved = await save(["0 Decide: rows 7 and 8?", true, "Both."], ["0 Try: it on a test team", true]);
    expect(saved.missed).toEqual([{ key: "0 Decide: rows 7 and 8?", done: true, note: "Both." }]);
    expect((await row("desk")).onYou.map((step) => step.text)).toEqual(["Decide: rows 7, 8 and 9?"]);
    // With nothing to save there is no version.
    await save(["0 Decide: rows 7 and 8?", true, "Both."]);
    expect((await doc()).version).toBe(3);
    await expect(saveSteps(db, { row: "nope", changes: [], by: "wemby", day: "2026-12-30" })).rejects.toThrow(UserError);
  });

  test("marking a row done ticks his steps and leaves the thread's, and undo brings the row back as it was", async () => {
    await desk(`${PLAN}- [ ] Ship it`);
    const before = (await doc()).body;
    expect(await move("done")).toBe(true);
    expect(await row("desk")).toMatchObject({ status: "Done", waitingOn: null, onYou: [], updatedBy: "wemby (on the screen)" });
    expect((await doc()).body).toContain("- [x] Decide: rows 7 and 8?\n- [ ] Ship it");
    expect(await move("done")).toBe(false);

    expect(await move("undo")).toBe(true);
    expect(await doc()).toMatchObject({ version: 3, made: "undo", body: before });
    expect(await row("desk")).toMatchObject({ status: "On you", waitingOn: "his look" });
    expect((await row("desk")).onYou).toHaveLength(2);
    // What he took back cannot be taken back again, and neither can what a thread wrote.
    expect(await move("undo")).toBe(false);
    await save(["0 Try: it on a test team", true]);
    await editFile(db, { row: "desk", new: "A note." });
    expect(await move("undo")).toBe(false);
  });

  test("a move made on an older picture of the row does nothing", async () => {
    await desk();
    await editFile(db, { row: "desk", old: "- [ ] Decide", new: "- [ ] Press: approve the price\n- [ ] Decide" });
    expect(await move("done", 1)).toBe(false);
    expect((await row("desk")).onYou).toHaveLength(3);
    await save(["0 Press: approve the price", true]);
    expect(await move("undo", 2)).toBe(false);
    expect((await doc()).version).toBe(3);
  });

  test("a thread can read what he saved, newest first", async () => {
    await desk();
    await save(["0 Try: it on a test team", true]);
    await editFile(db, { row: "desk", new: "A note." });
    await move("done");
    await move("undo");
    expect((await ownerSaves(db, "desk", 9, 4)).map(({ version }) => version)).toEqual([4, 2]);
    const saves = await ownerSaves(db, "desk", 2);
    expect(saves.map(({ version, undo, by }) => [version, undo, by])).toEqual([[5, true, "wemby (on the screen)"], [4, false, "wemby (on the screen)"]]);
    expect((await ownerSaves(db, "desk", 9)).map(({ version }) => version)).toEqual([5, 4, 2]);
  });
});

describe("schema", () => {
  test("running the migrations again changes nothing", async () => {
    await make("Kept");
    await migrate(db);
    expect(await ids()).toEqual(["kept"]);
  });
});
