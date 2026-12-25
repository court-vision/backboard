import { beforeEach, describe, expect, test } from "bun:test";

import type { Db } from "../db";
import { migrate } from "../db";
import { editDoc, listRows, markStands, markWrittenOver, ownerMove, readRow, setRow, UserError, writeDoc } from "../store";
import { testDb } from "./pglite";

let db: Db;
beforeEach(async () => {
  db = await testDb();
});

const ids = async () => (await listRows(db)).map((r) => `${"  ".repeat(r.depth)}${r.id}`);

describe("rows", () => {
  test("a new row gets an id from its title and lands last among its siblings", async () => {
    const a = await setRow(db, { title: "One trigger runner" });
    expect(a.created).toBe(true);
    expect(a.row.id).toBe("one-trigger-runner");
    expect(a.row.status).toBe("Not started");
    expect(a.row.onYou).toEqual([]);

    await setRow(db, { title: "The cron-runner revamp", parent: a.row.id });
    await setRow(db, { title: "Find & fix loops elsewhere!", parent: a.row.id });
    await setRow(db, { title: "Other work" });
    expect(await ids()).toEqual([
      "one-trigger-runner",
      "  the-cron-runner-revamp",
      "  find-fix-loops-elsewhere",
      "other-work",
    ]);
  });

  test("a second row with the same title gets a numbered id, and a chosen id is kept", async () => {
    await setRow(db, { title: "Audit" });
    expect((await setRow(db, { title: "Audit" })).row.id).toBe("audit-2");
    expect((await setRow(db, { title: "Audit" })).row.id).toBe("audit-3");
    expect((await setRow(db, { title: "Audit", id: "perf-audit" })).row.id).toBe("perf-audit");
    await expect(setRow(db, { title: "Again", id: "perf-audit" })).rejects.toThrow(UserError);
    await expect(setRow(db, { title: "Bad", id: "Has Spaces" })).rejects.toThrow(UserError);
  });

  test("set changes only the fields it is given", async () => {
    const { row } = await setRow(db, {
      title: "Loops",
      status: "Claude is waiting",
      waitingOn: "until 1:45 AM, to read the first night",
      onYou: ["Keep or move the five loops?", "  "],
      threadUrl: "https://claude.ai/code/project/x?thread=y",
      by: "Find loops thread",
    });
    expect(row.onYou).toEqual(["Keep or move the five loops?"]);
    expect(row.updatedBy).toBe("Find loops thread");

    const next = (await setRow(db, { row: row.id, status: "Claude is working", waitingOn: "" })).row;
    expect(next.status).toBe("Claude is working");
    expect(next.waitingOn).toBeNull();
    expect(next.onYou).toEqual(["Keep or move the five loops?"]);
    expect(next.threadUrl).toBe("https://claude.ai/code/project/x?thread=y");
    expect(next.title).toBe("Loops");
    expect(next.updatedBy).toBe("Find loops thread");

    const cleared = (await setRow(db, { row: row.id, onYou: [], threadUrl: null })).row;
    expect(cleared.onYou).toEqual([]);
    expect(cleared.threadUrl).toBeNull();
  });

  test("what cannot be right is refused in plain words", async () => {
    await expect(setRow(db, {})).rejects.toThrow("A new row needs a title.");
    await expect(setRow(db, { title: "  " })).rejects.toThrow("A row needs a title.");
    await expect(setRow(db, { title: "A", parent: "nope" })).rejects.toThrow('The parent row "nope" does not exist');
    await expect(setRow(db, { row: "nope", status: "Done" })).rejects.toThrow('The row "nope" does not exist');
    const { row } = await setRow(db, { title: "A" });
    await expect(setRow(db, { row: row.id, threadUrl: "javascript:alert(1)" })).rejects.toThrow("http or https");
    await expect(setRow(db, { row: row.id, status: "" })).rejects.toThrow("needs a status");
    await expect(setRow(db, { row: row.id, id: "b" })).rejects.toThrow("cannot be changed");
  });

  test("a row can move under another row, but never under itself or its own rows", async () => {
    const top = (await setRow(db, { title: "Top" })).row.id;
    const mid = (await setRow(db, { title: "Mid", parent: top })).row.id;
    const leaf = (await setRow(db, { title: "Leaf", parent: mid })).row.id;
    const other = (await setRow(db, { title: "Other" })).row.id;

    await expect(setRow(db, { row: top, parent: leaf })).rejects.toThrow("cannot be moved under itself");
    await expect(setRow(db, { row: top, parent: top })).rejects.toThrow("cannot be moved under itself");

    await setRow(db, { row: mid, parent: other });
    expect(await ids()).toEqual(["top", "other", "  mid", "    leaf"]);
    await setRow(db, { row: leaf, parent: null });
    expect(await ids()).toEqual(["top", "other", "  mid", "leaf"]);
  });

  test("after and first place a row among its siblings", async () => {
    for (const title of ["a", "b", "c"]) await setRow(db, { title });
    await setRow(db, { row: "c", first: true });
    expect(await ids()).toEqual(["c", "a", "b"]);
    await setRow(db, { row: "c", after: "a" });
    expect(await ids()).toEqual(["a", "c", "b"]);
    await setRow(db, { row: "a", after: "b" });
    expect(await ids()).toEqual(["c", "b", "a"]);
    await setRow(db, { title: "d", after: "c" });
    expect(await ids()).toEqual(["c", "d", "b", "a"]);
    await expect(setRow(db, { row: "a", after: "missing" })).rejects.toThrow("not a row beside this one");
    await expect(setRow(db, { row: "a", after: "b", first: true })).rejects.toThrow("not both");
  });

  test("an archived row leaves the list with everything under it", async () => {
    const top = (await setRow(db, { title: "Top" })).row.id;
    await setRow(db, { title: "Child", parent: top });
    await setRow(db, { title: "Stays" });
    await setRow(db, { row: top, archived: true });
    expect(await ids()).toEqual(["stays"]);
    expect((await listRows(db, { includeArchived: true })).map((r) => r.id)).toEqual(["top", "child", "stays"]);
    await setRow(db, { row: top, archived: false });
    expect(await ids()).toEqual(["top", "  child", "stays"]);
  });

  test("placing rows after the same sibling, however many times, keeps the newest right after it", async () => {
    await setRow(db, { title: "anchor" });
    await setRow(db, { title: "last" });
    const expected = ["anchor", "last"];
    // Each placement halves the gap after the anchor. Past about fifty there is no number left between
    // the two, and the siblings have to be spaced out again for the order to hold.
    for (let n = 1; n <= 70; n += 1) {
      await setRow(db, { id: `n${n}`, title: `Row ${n}`, after: "anchor" });
      expected.splice(1, 0, `n${n}`);
    }
    expect(await ids()).toEqual(expected);
    const positions = (await listRows(db)).map((row) => row.position);
    expect(new Set(positions).size).toBe(positions.length);

    // Moving an existing row to the same spot goes through the same path.
    await setRow(db, { row: "last", after: "anchor" });
    expect((await ids()).slice(0, 3)).toEqual(["anchor", "last", "n70"]);
  });

  test("two rows made at the same moment from one title each get their own id", async () => {
    const made = await Promise.all([setRow(db, { title: "Same title" }), setRow(db, { title: "Same title" })]);
    expect(made.map((result) => result.row.id).sort()).toEqual(["same-title", "same-title-2"]);
  });

  test("a change to the tree waits its turn before it looks at the tree", async () => {
    // Two moves at once must not each check for a loop against the tree as it was. The proof that they
    // cannot is that the tree lock is the first thing a change takes; on Postgres the second one waits there.
    const seen: string[] = [];
    const watched: Db = {
      query: (text, params) => db.query(text, params),
      tx: (fn) =>
        db.tx((sql) =>
          fn({
            query: (text, params) => {
              seen.push(text);
              return sql.query(text, params);
            },
          }),
        ),
    };
    await setRow(watched, { title: "A" });
    expect(seen[0]).toContain("pg_advisory_xact_lock");
    seen.length = 0;
    await setRow(watched, { title: "B" });
    await setRow(watched, { row: "a", parent: "b" });
    expect(seen.filter((text) => text.includes("pg_advisory_xact_lock"))).toHaveLength(2);
    expect(seen.findIndex((text) => text.includes("pg_advisory_xact_lock"))).toBe(0);
  });

  test("a loop in stored rows cannot hang a read or a move", async () => {
    await setRow(db, { title: "x" });
    await setRow(db, { title: "y", parent: "x" });
    await setRow(db, { title: "z" });
    // setRow refuses this, so damage the data directly, as a bug or a hand edit could.
    await db.query(`update rows set parent_id = 'y' where id = 'x'`);
    await expect(readRow(db, "x")).rejects.toThrow("form a loop");
    await expect(readRow(db, "y")).rejects.toThrow("form a loop");
    // A move near the loop still ends, and a row outside it still reads.
    await setRow(db, { row: "z", parent: "x" });
    expect((await readRow(db, "z").catch((error: Error) => error.message)) as unknown).toBe('The rows above "z" form a loop.');
    await setRow(db, { row: "z", parent: null });
    expect((await readRow(db, "z")).row.parentId).toBeNull();
  });
});

describe("docs", () => {
  test("write keeps every version and the list carries the plan counts", async () => {
    const { row } = await setRow(db, { title: "Runner" });
    expect((await listRows(db))[0].docVersion).toBeNull();

    const first = await writeDoc(db, { row: row.id, body: "## Plan\n- [x] bus\n- [ ] due times\n\n## Rules\nOne runner.", by: "t1" });
    expect(first.version).toBe(1);
    expect([first.planDone, first.planTotal]).toEqual([1, 2]);

    const second = await writeDoc(db, { row: row.id, body: "## Plan\n- [x] bus\n- [x] due times", ifVersion: 1 });
    expect(second.version).toBe(2);

    const listed = (await listRows(db))[0];
    expect([listed.docVersion, listed.planDone, listed.planTotal]).toEqual([2, 2, 2]);
    expect(listed.updatedBy).toBe("t1");

    const kept = await db.query<{ version: number }>("select version from docs where row_id = $1 order by version", [row.id]);
    expect(kept.map((d) => d.version)).toEqual([1, 2]);
  });

  test("write with a stale version is refused, so one thread cannot bury another's write", async () => {
    const { row } = await setRow(db, { title: "Runner" });
    await writeDoc(db, { row: row.id, body: "one" });
    await writeDoc(db, { row: row.id, body: "two" });
    await expect(writeDoc(db, { row: row.id, body: "three", ifVersion: 1 })).rejects.toThrow("is at version 2, not 1");
    await expect(writeDoc(db, { row: "nope", body: "x" })).rejects.toThrow('The row "nope" does not exist');
    await expect(writeDoc(db, { row: row.id, body: "x".repeat(400_001) })).rejects.toThrow("over 400 KB");
  });

  test("edit replaces one exact piece of text", async () => {
    const { row } = await setRow(db, { title: "Runner" });
    await writeDoc(db, { row: row.id, body: "## Plan\n- [ ] bus\n- [ ] due times\n" });
    const ticked = await editDoc(db, { row: row.id, old: "- [ ] bus", new: "- [x] bus", by: "revamp" });
    expect(ticked.version).toBe(2);
    expect(ticked.body).toBe("## Plan\n- [x] bus\n- [ ] due times\n");
    expect([ticked.planDone, ticked.planTotal]).toEqual([1, 2]);

    const added = await editDoc(db, { row: row.id, old: "- [ ] due times\n", new: "- [ ] due times\n- [ ] pre-game per team\n" });
    expect(added.planTotal).toBe(3);

    await expect(editDoc(db, { row: row.id, old: "- [ ] missing", new: "x" })).rejects.toThrow("was not found");
    await expect(editDoc(db, { row: row.id, old: "- [ ] ", new: "x" })).rejects.toThrow("2 times");
    await expect(editDoc(db, { row: row.id, old: "- [x] bus", new: "- [x] bus" })).rejects.toThrow("nothing would change");
    // A replacement is taken as written, not as a pattern.
    const literal = await editDoc(db, { row: row.id, old: "- [x] bus", new: "- [x] bus costs $1 & $& more" });
    expect(literal.body).toContain("- [x] bus costs $1 & $& more");
  });

  test("edit with no old text adds to the end, and starts the doc when there is none", async () => {
    const { row } = await setRow(db, { title: "Runner" });
    const started = await editDoc(db, { row: row.id, new: "## Notes\nFirst." });
    expect([started.version, started.body]).toEqual([1, "## Notes\nFirst."]);
    const more = await editDoc(db, { row: row.id, new: "Second." });
    expect(more.body).toBe("## Notes\nFirst.\n\nSecond.");
    await expect(editDoc(db, { row: row.id, new: "  " })).rejects.toThrow("nothing to add");
  });

  test("read returns the row, its doc, the docs above it top first, and the rows under it", async () => {
    const top = (await setRow(db, { title: "One trigger runner" })).row.id;
    const mid = (await setRow(db, { title: "Loops", parent: top })).row.id;
    const leaf = (await setRow(db, { title: "Pre-game", parent: mid })).row.id;
    await setRow(db, { title: "Hidden", parent: mid, archived: true });
    await writeDoc(db, { row: top, body: "## Rules\nThe time is the trigger." });
    await writeDoc(db, { row: mid, body: "## Plan\n- [ ] pre-game" });

    const read = await readRow(db, leaf);
    expect(read.row.id).toBe(leaf);
    expect(read.doc).toBeNull();
    expect(read.above.map((a) => a.row.id)).toEqual([top, mid]);
    expect(read.above[0].doc?.body).toContain("The time is the trigger.");
    expect(read.children).toEqual([]);

    const middle = await readRow(db, mid);
    expect(middle.above.map((a) => a.row.id)).toEqual([top]);
    expect(middle.children.map((c) => c.id)).toEqual([leaf]);
    expect(middle.doc?.planTotal).toBe(1);

    await expect(readRow(db, "nope")).rejects.toThrow('There is no row "nope"');
  });
});

describe("the owner's moves from the screen", () => {
  const OWNER = "wemby";
  const row = async (id = "desk") => (await readRow(db, id)).row;
  const make = () =>
    setRow(db, {
      title: "Desk",
      status: "On you",
      waitingOn: "his look",
      onYou: ["Try it on a test team.", "Say whether rows 7 and 8 are wanted."],
      by: "Build the desk",
    });

  test("marking a row done sets Done, ticks off every line, and keeps what the row said before", async () => {
    await make();
    const { row: done, changed } = await ownerMove(db, { row: "desk", move: "done", by: OWNER });
    expect(changed).toBe(true);
    expect(done.status).toBe("Done");
    expect(done.waitingOn).toBeNull();
    expect(done.onYou).toEqual([]);
    expect(done.updatedBy).toBe("wemby (on the screen)");
    expect(done.ownerMark).toMatchObject({
      status: "Done",
      by: OWNER,
      was: { status: "On you", waitingOn: "his look", onYou: ["Try it on a test team.", "Say whether rows 7 and 8 are wanted."] },
    });
    expect(done.ticked.map((entry) => entry.line)).toEqual(["Try it on a test team.", "Say whether rows 7 and 8 are wanted."]);
    expect(markStands(done)).toBe(true);
  });

  test("undoing the mark puts the row back as it was", async () => {
    await make();
    await ownerMove(db, { row: "desk", move: "done", by: OWNER });
    const { row: back, changed } = await ownerMove(db, { row: "desk", move: "not-done", by: OWNER });
    expect(changed).toBe(true);
    expect(back.status).toBe("On you");
    expect(back.waitingOn).toBe("his look");
    expect(back.onYou).toEqual(["Try it on a test team.", "Say whether rows 7 and 8 are wanted."]);
    expect(back.ownerMark).toBeNull();
    expect(back.ticked).toEqual([]);
  });

  test("a mark made on an older picture of the row is not made, so an ask he never saw is not ticked off", async () => {
    const seen = (await make()).row.updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await setRow(db, { row: "desk", onYou: ["Try it on a test team.", "Approve the new price before Friday."], by: "Build the desk" });
    const stale = await ownerMove(db, { row: "desk", move: "done", seen, by: OWNER });
    expect(stale).toMatchObject({ changed: false, stale: true });
    expect(stale.row.status).toBe("On you");
    expect(stale.row.onYou).toEqual(["Try it on a test team.", "Approve the new price before Friday."]);
    expect(stale.row.ticked).toEqual([]);
    // On the row as it is now, the mark is made.
    const fresh = await ownerMove(db, { row: "desk", move: "done", seen: stale.row.updatedAt, by: OWNER });
    expect(fresh).toMatchObject({ changed: true, stale: false });
    expect(fresh.row.status).toBe("Done");
  });

  test("undoing the mark brings back only what the mark ticked", async () => {
    await make();
    await ownerMove(db, { row: "desk", move: "done", by: OWNER });
    // He puts one line back and ticks it again on its own: that tick is no longer the mark's.
    await ownerMove(db, { row: "desk", move: "untick", line: "Try it on a test team.", by: OWNER });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ownerMove(db, { row: "desk", move: "tick", line: "Try it on a test team.", by: OWNER });
    // A thread says what the row waits on now.
    await setRow(db, { row: "desk", waitingOn: "the Friday build" });

    const back = (await ownerMove(db, { row: "desk", move: "not-done", by: OWNER })).row;
    expect(back.status).toBe("On you");
    expect(back.onYou).toEqual(["Say whether rows 7 and 8 are wanted."]);
    expect(back.ticked.map((entry) => entry.line)).toEqual(["Try it on a test team."]);
    expect(back.waitingOn).toBe("the Friday build");
    // So the line he ticked on its own still stays off when a thread sends it.
    const sent = await setRow(db, { row: "desk", onYou: ["Try it on a test team.", "Say whether rows 7 and 8 are wanted."] });
    expect(sent.row.onYou).toEqual(["Say whether rows 7 and 8 are wanted."]);
  });

  test("a line he put back stays on the row once, where it is, when the mark is undone", async () => {
    await make();
    await ownerMove(db, { row: "desk", move: "done", by: OWNER });
    await ownerMove(db, { row: "desk", move: "untick", line: "Say whether rows 7 and 8 are wanted.", by: OWNER });
    const back = (await ownerMove(db, { row: "desk", move: "not-done", by: OWNER })).row;
    expect(back.onYou).toEqual(["Try it on a test team.", "Say whether rows 7 and 8 are wanted."]);
    expect(back.ticked).toEqual([]);
  });

  test("a row that already says Done is not marked, and an undo with no mark changes nothing", async () => {
    await setRow(db, { title: "Desk", status: "done", onYou: ["One last look."] });
    expect((await ownerMove(db, { row: "desk", move: "done", by: OWNER })).changed).toBe(false);
    expect((await ownerMove(db, { row: "desk", move: "not-done", by: OWNER })).changed).toBe(false);
    expect((await row()).onYou).toEqual(["One last look."]);
  });

  test("ticking a line takes it off, and putting it back returns it", async () => {
    await make();
    const ticked = (await ownerMove(db, { row: "desk", move: "tick", line: "Try it on a test team.", by: OWNER })).row;
    expect(ticked.onYou).toEqual(["Say whether rows 7 and 8 are wanted."]);
    expect(ticked.ticked).toMatchObject([{ line: "Try it on a test team.", by: OWNER }]);
    expect(ticked.status).toBe("On you");

    const back = (await ownerMove(db, { row: "desk", move: "untick", line: "Try it on a test team.", by: OWNER })).row;
    expect(back.onYou).toEqual(["Say whether rows 7 and 8 are wanted.", "Try it on a test team."]);
    expect(back.ticked).toEqual([]);
  });

  test("a move that no longer fits the row changes nothing", async () => {
    await make();
    expect((await ownerMove(db, { row: "desk", move: "tick", line: "A line that is not there.", by: OWNER })).changed).toBe(false);
    expect((await ownerMove(db, { row: "desk", move: "untick", line: "Try it on a test team.", by: OWNER })).changed).toBe(false);
    expect((await row()).updatedBy).toBe("Build the desk");
    await expect(ownerMove(db, { row: "nope", move: "done", by: OWNER })).rejects.toThrow(UserError);
  });

  test("the merge chain's own lines are not his to tick, and a mark leaves them", async () => {
    await make();
    await db.query(`update rows set on_you = on_you || '["Merge chain: backend#1 failed its checks."]'::jsonb where id = 'desk'`);
    expect((await ownerMove(db, { row: "desk", move: "tick", line: "Merge chain: backend#1 failed its checks.", by: OWNER })).changed).toBe(false);
    const done = (await ownerMove(db, { row: "desk", move: "done", by: OWNER })).row;
    expect(done.onYou).toEqual(["Merge chain: backend#1 failed its checks."]);
    expect(done.ticked).toHaveLength(2);
    const back = (await ownerMove(db, { row: "desk", move: "not-done", by: OWNER })).row;
    expect(back.onYou).toEqual(["Try it on a test team.", "Say whether rows 7 and 8 are wanted.", "Merge chain: backend#1 failed its checks."]);
  });

  test("a line he ticked off stays off when a thread sends its old list again", async () => {
    await make();
    await ownerMove(db, { row: "desk", move: "tick", line: "Try it on a test team.", by: OWNER });
    const sent = await setRow(db, {
      row: "desk",
      onYou: ["Try it  on a test team. ", "Say whether rows 7 and 8 are wanted.", "Look at the fix for the header."],
      by: "Build the desk",
    });
    expect(sent.row.onYou).toEqual(["Say whether rows 7 and 8 are wanted.", "Look at the fix for the header."]);
    expect(sent.leftOut.map((entry) => entry.line)).toEqual(["Try it on a test team."]);
    expect(sent.overrode).toBeNull();
    // Once he puts it back, it is a thread's to send again.
    await ownerMove(db, { row: "desk", move: "untick", line: "Try it on a test team.", by: OWNER });
    const again = await setRow(db, { row: "desk", onYou: ["Try it on a test team."] });
    expect(again.row.onYou).toEqual(["Try it on a test team."]);
    expect(again.leftOut).toEqual([]);
  });

  test("a line he ticked off stays off when it is sent with a word for its kind, or with another one", async () => {
    await make();
    await ownerMove(db, { row: "desk", move: "tick", line: "Try it on a test team.", by: OWNER });
    const sorted = await setRow(db, { row: "desk", onYou: ["Try: Try it on a test team.", "Decide: Say whether rows 7 and 8 are wanted."] });
    expect(sorted.row.onYou).toEqual(["Decide: Say whether rows 7 and 8 are wanted."]);
    expect(sorted.leftOut.map((entry) => entry.line)).toEqual(["Try it on a test team."]);
    await ownerMove(db, { row: "desk", move: "tick", line: "Decide: Say whether rows 7 and 8 are wanted.", by: OWNER });
    expect((await setRow(db, { row: "desk", onYou: ["Press: Say whether rows 7 and 8 are wanted."] })).row.onYou).toEqual([]);
  });

  test("a line that is on the row stays when it is sent again, although he ticked it off with another word", async () => {
    await make();
    const both = ["Try: Look at the pane", "Press: Look at the pane"];
    await setRow(db, { row: "desk", onYou: both });
    await ownerMove(db, { row: "desk", move: "tick", line: both[0], by: OWNER });
    // He ticked one of the two.
    expect((await setRow(db, { row: "desk", onYou: both })).row.onYou).toEqual([both[1]]);
    await ownerMove(db, { row: "desk", move: "tick", line: both[1], by: OWNER });
    expect((await setRow(db, { row: "desk", onYou: both })).row.onYou).toEqual([]);
    // He put one back.
    await ownerMove(db, { row: "desk", move: "untick", line: both[0], by: OWNER });
    const sent = await setRow(db, { row: "desk", onYou: both });
    expect(sent.row.onYou).toEqual([both[0]]);
    expect(sent.leftOut.map((entry) => entry.line)).toEqual([both[1]]);
  });

  test("another status over his mark is written, and the mark keeps a note of it", async () => {
    await make();
    await ownerMove(db, { row: "desk", move: "done", by: OWNER });
    // The same word again, or other fields, leave the mark standing.
    expect((await setRow(db, { row: "desk", status: "done", threadUrl: "https://example.com/t" })).overrode).toBeNull();
    expect(markStands(await row())).toBe(true);

    const over = await setRow(db, { row: "desk", status: "On you", onYou: ["Try it on a test team."], by: "Build the desk" });
    expect(over.row.status).toBe("On you");
    expect(over.row.onYou).toEqual([]);
    expect(over.leftOut).toHaveLength(1);
    expect(over.overrode?.overridden).toMatchObject({ status: "On you", by: "Build the desk" });
    expect(markStands(over.row)).toBe(false);
    expect(markWrittenOver(over.row)).toBe(true);
    expect(over.row.ownerMark?.was.status).toBe("On you");

    // The mark is history now: it cannot be undone, and a thread that sets Done later does not revive it.
    expect((await ownerMove(db, { row: "desk", move: "not-done", by: OWNER })).changed).toBe(false);
    const later = await setRow(db, { row: "desk", status: "Done" });
    expect(later.overrode).toBeNull();
    expect(markStands(later.row)).toBe(false);
    expect(markWrittenOver(later.row)).toBe(false);
    // He can mark it again, and that mark is a new one.
    await setRow(db, { row: "desk", status: "In review" });
    const again = (await ownerMove(db, { row: "desk", move: "done", by: OWNER })).row;
    expect(markStands(again)).toBe(true);
    expect(again.ownerMark?.was.status).toBe("In review");
    expect(again.ownerMark?.overridden).toBeUndefined();
  });
});

describe("schema", () => {
  test("running the migrations again changes nothing", async () => {
    await setRow(db, { title: "Kept" });
    await migrate(db);
    expect(await ids()).toEqual(["kept"]);
  });
});
