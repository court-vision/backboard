import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createConnector, INSTRUCTIONS } from "../connector";
import { connectorTokens, refuse } from "../connector-auth";
import type { Db } from "../db";
import { sendDesignDoc } from "../design-docs";
import { readPass } from "../pass";
import { ANSWERED, ownerMove, readRow, saveSteps } from "../store";
import { FakeGitHub, failedRun, red } from "./fake-github";
import { testDb } from "./pglite";
import { makeRow, setField } from "./rows";

const TOKEN = "test-token-that-is-long-enough-0001";
const URL_ = "http://backboard.test/api/mcp";

let db: Db;
let connector: (request: Request) => Promise<Response>;
let client: Client;
/** The GitHub the connector reads a declared chain with. null is a server with no token. */
let github: FakeGitHub | null = null;

/** Drives the connector in this process, the way Claude would over the network. */
async function connect(token: string | null): Promise<Client> {
  const c = new Client({ name: "test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(URL_), {
    authProvider: token === null ? undefined : { token: async () => token },
    fetch: async (input, init) => connector(new Request(input as string | URL, init)),
  });
  await c.connect(transport);
  return c;
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text?: string }[];
  return { text: content.map((part) => part.text ?? "").join("\n"), isError: result.isError === true };
}

const file = (fields: string, doc = "") => `---\n${fields}\n---\n${doc && `\n${doc}`}`;
/** Takes a row that a test made off the list, so that the next one does not see it. */
const putAway = (row: string) => setField(db, row, "archived", "true");

beforeAll(async () => {
  db = await testDb();
  connector = createConnector(async () => db, { BACKBOARD_CONNECTOR_TOKEN: TOKEN }, () => github);
  client = await connect(TOKEN);
});

describe("the token check", () => {
  const request = (headers: Record<string, string> = {}, url = URL_) => new Request(url, { method: "POST", headers });

  test("is off when no token is set, or the token is too short", () => {
    expect(refuse(request({ authorization: `Bearer ${TOKEN}` }), {})?.status).toBe(503);
    expect(refuse(request({ authorization: "Bearer short" }), { BACKBOARD_CONNECTOR_TOKEN: "short" })?.status).toBe(503);
    expect(connectorTokens({ BACKBOARD_CONNECTOR_TOKEN: "short" })).toEqual([]);
  });

  test("turns away a missing or wrong token", () => {
    const env = { BACKBOARD_CONNECTOR_TOKEN: TOKEN };
    const none = refuse(request(), env);
    expect(none?.status).toBe(401);
    expect(none?.headers.get("www-authenticate")).toContain("Bearer");
    expect(refuse(request({ authorization: "Bearer wrong-token-wrong-token-wrong" }), env)?.status).toBe(401);
    expect(refuse(request({ authorization: `Basic ${TOKEN}` }), env)?.status).toBe(401);
  });

  test("never reads the token from the URL", () => {
    const env = { BACKBOARD_CONNECTOR_TOKEN: TOKEN };
    expect(refuse(request({}, `${URL_}?token=${TOKEN}&access_token=${TOKEN}&api_key=${TOKEN}`), env)?.status).toBe(401);
  });

  test("lets the right token through, as a bearer token or an x-api-key header", () => {
    const env = { BACKBOARD_CONNECTOR_TOKEN: `${TOKEN}, second-token-that-is-long-enough-02` };
    expect(refuse(request({ authorization: `Bearer ${TOKEN}` }), env)).toBeNull();
    expect(refuse(request({ authorization: `bearer   ${TOKEN}` }), env)).toBeNull();
    expect(refuse(request({ "x-api-key": TOKEN }), env)).toBeNull();
    expect(refuse(request({ authorization: "Bearer second-token-that-is-long-enough-02" }), env)).toBeNull();
  });

  test("an MCP client without the token cannot connect", async () => {
    await expect(connect(null)).rejects.toThrow();
    await expect(connect("wrong-token-wrong-token-wrong")).rejects.toThrow();
  });
});

describe("the connector", () => {
  test("hands Claude the instructions and exactly eight calls", async () => {
    expect(client.getServerVersion()?.name).toBe("backboard");
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["chain", "doc", "edit", "image", "read", "search", "tree", "write"]);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName.tree.annotations?.readOnlyHint).toBe(true);
    expect(byName.read.annotations?.readOnlyHint).toBe(true);
    expect(byName.write.annotations?.readOnlyHint).toBe(false);
    expect(byName.write.inputSchema.required).toEqual(["body"]);
    // Each of these two takes a row or a design doc.
    for (const name of ["read", "edit"]) expect(Object.keys(byName[name].inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["row", "doc"]));
    expect(byName.search.annotations?.readOnlyHint).toBe(true);
    expect(byName.search.inputSchema.required).toEqual(["query"]);
    // A session of Claude Code is handed only the first 4,096 characters of the text, so all that every row needs has to be in them.
    for (const word of ["Do that before you ask the owner", "one markdown file", "title: ", "status: ", "waiting_on:", "thread: ", "parent: ", '"## Plan" is a checklist', '"Press: "', '"Decide: "', '"Try: "', "What the owner does on the screen", "do not ask again for what they ticked", "Work of yours that hangs on an answer", `it becomes ${ANSWERED}`, "Read your row when you come back to it", "goes in a design doc beside the row's file", "call doc to make, change or fetch one"]) {
      expect(INSTRUCTIONS.slice(0, 4096)).toContain(word);
    }
    expect(byName.chain.annotations?.readOnlyHint).toBe(false);
    expect(byName.chain.inputSchema.required).toEqual(["row", "steps"]);
    // The text is all that keeps a chain's checks in shape, so it has to name each one.
    for (const word of ['"ci"', '"threads"', "- reviews:", "- any_of:", "**Verdict:** fix first", '"deployed"', '"deployed:<environment>"', "- plan:", "A step can also be a wait", "A wait holds nothing", "first paragraph of its description", "why the owner should care", "plain prose", "No file paths", "marked d2", "leave colors, themes and fonts out", "write and edit say whether each diagram drew", "Call image and it says how"]) {
      expect(INSTRUCTIONS).toContain(word);
    }
  });

  test("tree on an empty board says how to start", async () => {
    const out = await call("tree");
    expect(out.isError).toBe(false);
    expect(out.text).toContain("no rows yet");
  });

  test("a thread makes its rows, and a child reads the files above it", async () => {
    const top = await call("write", {
      body: file(
        "title: One trigger runner\nstatus: In progress",
        "Rules the owner set go here.\n\n## Plan\n\n- [x] The bus\n- [ ] Timed events\n- [ ] Loops elsewhere\n\n## Rules\n\nNo no-op calls.",
      ),
      by: "Coordinator",
    });
    expect(top).toEqual({ isError: false, text: 'Made the row "one-trigger-runner", status "In progress", plan 1 of 3.' });

    const child = await call("write", {
      body: file(
        "title: Find and fix loops elsewhere\nparent: one-trigger-runner\nstatus: Waiting\nwaiting_on: the first night after the merge, until 9 AM\nthread: https://claude.ai/thread/abc",
        "## Plan\n- [ ] Decide: the two flush loops in the backend, keep or move?\n  - Keeping them costs nothing.",
      ),
    });
    expect(child.text).toBe(
      'Made the row "find-and-fix-loops-elsewhere", status "Waiting", plan 0 of 1.\nOn the owner now: "Decide: the two flush loops in the backend, keep or move?".',
    );

    const found = await call("search", { query: "no-op calls" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("1 row. Each shows");
    expect(found.text).toContain("- one-trigger-runner: One trigger runner [In progress]\n    Rules: No no-op calls.");
    expect((await call("search", { query: "flush loops" })).text).toContain(
      "- find-and-fix-loops-elsewhere: Find and fix loops elsewhere [Waiting; under one-trigger-runner]\n    On you: the two flush loops",
    );
    const closest = await call("search", { query: "flush loops zebra" });
    expect(closest.text).toContain("None has all of the words");
    expect(closest.text).toContain("    does not have: zebra");
    expect((await call("search", { query: "zebra" })).text).toContain("No row or doc has any of these words: zebra.");
    expect((await call("search", { query: "x" })).isError).toBe(true);

    const read = await call("read", { row: "find-and-fix-loops-elsewhere" });
    expect(read.isError).toBe(false);
    // The parent's file comes first, then the row's own.
    const parentAt = read.text.indexOf('<file row="one-trigger-runner" version="1"');
    const ownAt = read.text.indexOf('<file row="find-and-fix-loops-elsewhere" version="1"');
    expect(parentAt).toBeGreaterThan(-1);
    expect(ownAt).toBeGreaterThan(parentAt);
    expect(read.text).toContain("No no-op calls.");
    expect(read.text).toContain("status: Waiting\nwaiting_on: the first night after the merge, until 9 AM");
    expect(read.text).toContain("No rows under this one.");
    expect(read.text).toContain("merge chain: none");

    const own = await call("read", { row: "find-and-fix-loops-elsewhere", above: false });
    expect(own.text).not.toContain('<file row="one-trigger-runner"');

    const tree = await call("tree");
    expect(tree.text.split("\n")).toEqual([
      "- one-trigger-runner: One trigger runner [In progress; plan 1 of 3; v1]",
      "  - find-and-fix-loops-elsewhere: Find and fix loops elsewhere [Waiting (the first night after the merge, until 9 AM); plan 0 of 1; 1 on the owner; v1]",
    ]);
    const under = await call("tree", { under: "find-and-fix-loops-elsewhere" });
    expect(under.text).toStartWith("- find-and-fix-loops-elsewhere:");
  });

  test("a child ticks a step in its parent's plan and adds one", async () => {
    const ticked = await call("edit", { row: "one-trigger-runner", old: "- [ ] Timed events", new: "- [x] Timed events" });
    expect(ticked.text).toBe('"one-trigger-runner" is now at version 2, status "In progress", plan 2 of 3.');
    const added = await call("edit", {
      row: "one-trigger-runner",
      old: "- [ ] Loops elsewhere",
      new: "- [ ] Loops elsewhere\n- [ ] Pre-game per team",
    });
    expect(added.text).toContain('version 3, status "In progress", plan 2 of 4.');
    const appended = await call("edit", { row: "one-trigger-runner", new: "## Lessons\n\nRead the column type." });
    expect(appended.text).toContain("version 4");

    const old = await call("read", { row: "one-trigger-runner", version: 1 });
    expect(old.text).toContain("as it was at version 1 (the newest is 4)");
    expect(old.text).toContain("- [ ] Timed events");
    const missing = await call("read", { row: "one-trigger-runner", version: 9 });
    expect(missing.isError).toBe(true);
  });

  test("a write or an edit says how the doc's diagrams came out, and saves the doc either way", async () => {
    const wrote = await call("write", { body: file("title: Draw it", "How it flows:\n\n```d2\ncron -> platform -> db\n```") });
    expect(wrote.isError).toBe(false);
    expect(wrote.text).toBe('Made the row "draw-it", status "Not started".\nIts diagram drew.');

    const broke = await call("edit", { row: "draw-it", old: "platform -> db", new: "platform -> " });
    expect(broke.isError).toBe(false);
    expect(broke.text).toBe(
      '"draw-it" is now at version 2, status "Not started".\nThe diagram that opens on line 11 did not draw, so the screen shows its source and the error instead: line 12: connection missing destination.',
    );
    const read = await call("read", { row: "draw-it", above: false });
    expect(read.text).toContain("```d2\ncron -> platform -> \n```");
    await putAway("draw-it");
  }, 30_000);

  test("a thread adds an image from its shell, and a write says whether the doc's images show", async () => {
    const help = await call("image", { by: "A thread" });
    expect(help.isError).toBe(false);
    const [send, fetchIt] = help.text.split("\n").filter((line) => line.startsWith("curl "));
    expect(send).toEndWith("--data-binary @shot.png http://backboard.test/image");
    expect(fetchIt).toEndWith("-o shot.png http://backboard.test/image/<id>");
    const token = /Bearer ([^"]+)/.exec(send)![1];
    const env = { BACKBOARD_CONNECTOR_TOKEN: TOKEN };
    expect(readPass("image", new Request("http://backboard.test/image", { headers: { authorization: `Bearer ${token}` } }), env)?.by).toBe("A thread");
    // The pass opens the images and not the connector.
    expect(refuse(new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${token}` } }), env)?.status).toBe(401);

    const wrote = await call("write", { row: "with-image", body: file("title: With an image", "![The mock he picked](/tmp/mock.png)") });
    expect(wrote.isError).toBe(false);
    expect(wrote.text).toContain('status "Not started".\nThe image on line 9 does not show');
    expect((await call("search", { query: "mock picked" })).text).toContain("- with-image: With an image");
    await putAway("with-image");
  });

  test("a thread puts a design doc on a row, and the rows say what there is to read", async () => {
    const help = await call("doc", { by: "A thread" });
    expect(help.isError).toBe(false);
    const [send, fetchIt] = help.text.split("\n").filter((line) => line.startsWith("curl "));
    expect(send).toEndWith("--data-binary @design.md http://backboard.test/doc");
    expect(fetchIt).toEndWith("-o <new-name>.md http://backboard.test/doc/<id>");
    const pass = readPass("doc", new Request("http://backboard.test/doc", { headers: { authorization: `Bearer ${/Bearer ([^"]+)/.exec(send)![1]}` } }), { BACKBOARD_CONNECTOR_TOKEN: TOKEN });
    expect(pass?.by).toBe("A thread");

    await call("write", { row: "walrus", body: file("title: Walrus") });
    await call("write", { row: "walrus-child", body: file("title: Under it\nparent: walrus") });
    await sendDesignDoc(db, "---\ntitle: How a walrus swims\nabout: Agreed on Dec 30\nrow: walrus\n---\n\n## The stroke\n\nFlippers first.", pass!.by);

    // Its row names it, and so do the rows under that one. The text is not in either answer.
    const line = /- how-a-walrus-swims: How a walrus swims \[v1, \d{4}-\d\d-\d\d\] Agreed on Dec 30/;
    const row = (await call("read", { row: "walrus" })).text;
    expect(row).toContain("The design docs of this row");
    expect(row).toMatch(line);
    expect(row).not.toContain("Flippers");
    const child = (await call("read", { row: "walrus-child" })).text;
    expect(child).toContain('The design docs of the row above, "walrus"');
    expect(child).toMatch(line);
    expect((await call("read", { row: "walrus-child", above: false })).text).not.toMatch(line);

    expect((await call("search", { query: "flippers" })).text).toContain("- how-a-walrus-swims: How a walrus swims [a doc: read it with doc; under walrus]");
    const edited = await call("edit", { doc: "how-a-walrus-swims", old: "Flippers first.", new: "Tail first. ![A drawing](/tmp/tail.png)", by: "Another thread" });
    expect(edited.text).toStartWith('The doc "how-a-walrus-swims" is now at version 2.\nThe image on line ');
    const read = (await call("read", { doc: "how-a-walrus-swims" })).text;
    expect(read).toContain('A design doc of the row "walrus"');
    expect(read).toMatch(/<doc id="how-a-walrus-swims" version="2" saved="[^"]+" by="Another thread">\n---\ntitle: How a walrus swims\n/);
    expect((await call("read", { doc: "how-a-walrus-swims", version: 1 })).text).toContain("Flippers first.");

    for (const args of [{}, { row: "walrus", doc: "how-a-walrus-swims" }]) {
      expect(await call("read", args)).toMatchObject({ isError: true, text: expect.stringContaining("one of the two") });
      expect(await call("edit", { ...args, new: "x" })).toMatchObject({ isError: true, text: expect.stringContaining("one of the two") });
    }
    expect(await call("read", { doc: "no-such-doc" })).toMatchObject({ isError: true, text: expect.stringContaining('There is no doc "no-such-doc"') });
    expect(await call("read", { row: "how-a-walrus-swims" })).toMatchObject({ isError: true, text: expect.stringContaining("is a design doc, not a row. Give its id as doc") });
    await putAway("walrus");
  });

  test("a field is changed with an edit, and one that a write leaves out stays", async () => {
    const row = "find-and-fix-loops-elsewhere";
    const done = await call("edit", { row, old: "status: Waiting\nwaiting_on: the first night after the merge, until 9 AM", new: "status: Done\nwaiting_on:" });
    expect(done.text).toStartWith(`"${row}" is now at version 2, status "Done", plan 0 of 1.\nOn the owner now:`);
    const moved = await call("write", { row, if_version: 2, body: file("parent:", "Nothing is left.") });
    expect(moved.text).toBe(`"${row}" is now at version 3, status "Done".`);
    const read = await call("read", { row, above: false });
    expect(read.text).toContain("title: Find and fix loops elsewhere\nstatus: Done\nwaiting_on:\nthread: https://claude.ai/thread/abc\nparent:\n---\n\nNothing is left.");
    await call("edit", { row, old: "parent:", new: "parent: one-trigger-runner" });
  });

  test("mistakes come back as errors the caller can act on, and change nothing", async () => {
    const noRow = await call("read", { row: "nope" });
    expect(noRow.isError).toBe(true);
    expect(noRow.text).toContain('There is no row "nope"');

    const stale = await call("write", { row: "one-trigger-runner", body: "x", if_version: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain("is at version 4, not 1");

    const notFound = await call("edit", { row: "one-trigger-runner", old: "not in the doc", new: "y" });
    expect(notFound.isError).toBe(true);

    const cycle = await call("edit", { row: "one-trigger-runner", old: "parent:", new: "parent: find-and-fix-loops-elsewhere" });
    expect(cycle.isError).toBe(true);

    const untitled = await call("write", { body: file("status: Done") });
    expect(untitled.isError).toBe(true);

    const field = await call("edit", { row: "one-trigger-runner", old: "status:", new: "state:" });
    expect(field.isError).toBe(true);
    expect(field.text).toContain("A row has no field state");

    const still = await call("read", { row: "one-trigger-runner", above: false });
    expect(still.text).toContain('version="4"');
    expect(still.text).toContain("parent:\n---");
  });

  test("a thread declares a merge chain, and read and tree show where it stands", async () => {
    const declared = await call("chain", {
      row: "find-and-fix-loops-elsewhere",
      by: "Loops thread",
      steps: [
        { pr: "court-vision/backend#226", reviews: [{ any_of: ["coderabbitai[bot]", "The second reader"], why: "It moves money." }, { any_of: ["maya"] }] },
        { pr: "https://github.com/court-vision/cron-runner/pull/19", key: "runner", after: ["backend-226"], reviews: [] },
        { pr: "court-vision/docs#12", after: ["backend-226"], reviews: [], done: [], method: "squash", plan: "Move the plan to the docs repo" },
      ],
    });
    expect(declared.isError).toBe(false);
    expect(declared.text.split("\n")).toEqual([
      'The merge chain of "find-and-fix-loops-elsewhere" is declared.',
      "GitHub was not read: BACKBOARD_GITHUB_TOKEN is not set on the server.",
      "No plan step is said on backend-226, runner. Give plan when the row's doc has a plan, so the owner sees which step each merge finishes.",
      "",
      "merge chain: not started (0 of 3 done). The owner starts it from the screen.",
      "  1. backend-226: court-vision/backend#226 [pending]",
      "     summary: not read from GitHub yet",
      "     plan: not said",
      "     needs: a review by coderabbitai or The second reader [not read] (It moves money.)",
      "     needs: a review by maya [not read]",
      "     ready: ci, threads; done: deployed; not read from GitHub yet",
      "  2. runner: court-vision/cron-runner#19, after backend-226 [pending]",
      "     summary: not read from GitHub yet",
      "     plan: not said",
      "     reviews: none needed",
      "     ready: ci, threads; done: deployed; not read from GitHub yet",
      "  3. docs-12: court-vision/docs#12, after backend-226 [pending]",
      "     summary: not read from GitHub yet",
      "     plan: Move the plan to the docs repo",
      "     reviews: none needed",
      "     ready: ci, threads; done: nothing; squash merge; not read from GitHub yet",
    ]);

    const read = await call("read", { row: "find-and-fix-loops-elsewhere", above: false });
    expect(read.text).toContain("merge chain: not started (0 of 3 done)");
    expect(read.text).toContain("  2. runner: court-vision/cron-runner#19, after backend-226 [pending]");
    expect((await call("tree", { under: "find-and-fix-loops-elsewhere" })).text).toContain("chain 0 of 3");
    // A chain is no part of the file, so declaring one makes no version.
    expect(read.text).toContain('<file row="find-and-fix-loops-elsewhere" version="4"');
  });

  test("declaring a chain reads GitHub at once, so what is already merged shows as merged, and merges nothing", async () => {
    await makeRow(db, { id: "tool", title: "The tool", parentId: "one-trigger-runner" });
    github = new FakeGitHub();
    github.add("court-vision/backboard#1", {
      state: "closed",
      merged: true,
      mergeSha: "4d83c21aaaa",
      title: "Rows, docs and the connector",
      body: "## What this is\n\nOne screen of rows, each with a doc, and the connector threads keep them through.\n\n## How\n\n- `src/lib/store.ts`",
    });
    // A description that opens with a list of files has no blurb to show.
    github.add("court-vision/docs#14", { title: "Track work in Backboard", body: "## Files\n\n```\nCLAUDE.md\n```" });
    try {
      const steps = [
        { key: "step-1", pr: "court-vision/backboard#1", reviews: [], done: [], plan: "Step 1: rows and docs" },
        { key: "rule", pr: "court-vision/docs#14", reviews: [], done: [], plan: "The tracking rule says Backboard" },
      ];
      const declared = await call("chain", { row: "tool", steps });
      expect(declared.isError).toBe(false);
      expect(declared.text.split("\n")).toEqual([
        'The merge chain of "tool" is declared.',
        "Read from GitHub just now.",
        "Under each step the owner reads the summary shown below, the first paragraph of the pull request's description. Where it does not say in plain prose what the pull request does and why the owner should care, edit the description: the screen follows it.",
        "No opening paragraph was found in the description of rule, so the screen shows only the title there. Open the description with a short blurb on what the pull request does and why the owner should care.",
        "",
        "merge chain: not started (1 of 2 done). The owner starts it from the screen.",
        expect.stringMatching(/^  1\. step-1: court-vision\/backboard#1 \[done\]$/),
        "     title: Rows, docs and the connector",
        "     summary: One screen of rows, each with a doc, and the connector threads keep them through.",
        "     plan: Step 1: rows and docs",
        "     reviews: none needed",
        expect.stringMatching(/^     ready: ci, threads; done: nothing; read from GitHub 20/),
        "  2. rule: court-vision/docs#14 [ready] every check passed",
        "     title: Track work in Backboard",
        "     summary: none: the description has no opening paragraph",
        "     plan: The tracking rule says Backboard",
        "     reviews: none needed",
        expect.stringMatching(/^     ready: ci, threads; done: nothing; read from GitHub 20/),
      ]);
      expect(github.mergeAttempts).toBe(0);
      expect((await call("tree", { under: "tool" })).text).toContain("chain 1 of 2");

      // GitHub being down does not undo the declaration: the steps are there, unread.
      github.down = true;
      const again = await call("chain", { row: "tool", steps: [{ ...steps[1], key: "rule-again" }] });
      expect(again.isError).toBe(false);
      expect(again.text).toContain("GitHub could not be read for every step, and those are left as they were (a new step shows as not read): court-vision/docs#14:");
      expect(again.text).toContain("  1. rule-again: court-vision/docs#14 [pending]");
      expect(again.text).toMatch(/\n     may be behind: GitHub could not be read since 20\S+\. Backboard reads it again by itself at 20\S+/);
    } finally {
      github = null;
      await call("chain", { row: "tool", steps: [] });
    }
  });

  test("a thread declares a wait, and read and tree say until when, why, and that it is over", async () => {
    await makeRow(db, { id: "waiting", title: "Waiting work" });
    await makeRow(db, { id: "first", title: "Work that goes first" });
    const steps = (wait: Record<string, unknown>) => [
      { key: "hold", wait: { why: "The merge restarts the api.", from: "2126-12-26T09:00:00-06:00", chain: "first", event: "the job has run one clean night", ...wait } },
      { pr: "court-vision/backend#226", key: "api", after: ["hold"], reviews: [] },
    ];
    const declared = await call("chain", { row: "waiting", steps: steps({}) });
    expect(declared.isError).toBe(false);
    expect(declared.text).toContain(
      [
        "merge chain: not started (0 of 1 done). The owner starts it from the screen.",
        "  1. hold: a wait [the screen tells the owner to hold off]",
        "     from: 2126-12-26T15:00:00.000Z (not yet)",
        "     chain: first (that row has no chain yet)",
        "     event: the job has run one clean night (not said to have happened)",
        "     why: The merge restarts the api.",
        "  2. api: court-vision/backend#226, after hold [pending]",
      ].join("\n"),
    );
    expect((await call("tree", { under: "waiting" })).text).toContain(
      "chain 0 of 1, not read yet, wait until 2126-12-26T15:00:00.000Z, and “Work that goes first” has merged, and the job has run one clean night",
    );
    const said = await call("chain", { row: "waiting", steps: steps({ from: "2025-12-26T15:00:00Z", chain: undefined, happened: true }) });
    expect(said.text).toContain("  1. hold: a wait [over]\n     from: 2025-12-26T15:00:00.000Z (it has come)\n     event: the job has run one clean night (happened, said ");
    expect((await call("chain", { row: "waiting", steps: steps({ from: "tomorrow" }) })).text).toContain("is not a time with its zone");
    for (const row of ["waiting", "first"]) await putAway(row);
  });

  test("a thread says which check needs another step, and read says it back", async () => {
    await makeRow(db, { id: "registered", title: "A new service" });
    github = new FakeGitHub();
    github.add("court-vision/registry#30");
    github.add("court-vision/service#5", { ci: red(failedRun("contract", 7, "2026-12-27T20:00:00Z")) });
    const why = "The registry learns of this service with that merge.";
    const declare = (check: string) =>
      call("chain", {
        row: "registered",
        steps: [
          { key: "registry", pr: "court-vision/registry#30", reviews: [], done: [], plan: "Register it" },
          { key: "service", pr: "court-vision/service#5", after: ["registry"], reviews: [], done: [], plan: "Check it", needs: [{ check, step: "registry", why }] },
        ],
      });
    try {
      const { text } = await declare("contract");
      expect((await call("tree", { under: "registered" })).text).toContain("chain 0 of 2, ready to merge");
      expect(text).toContain(`     needs: the check "contract" needs registry (${why})\n     ready: ci, threads; done: nothing`);
      expect(text).toContain("contract waits for registry#30, and is run again then");
      expect(text).not.toContain("no check of that name");
      expect((await call("read", { row: "registered", above: false })).text).toContain('needs: the check "contract" needs registry');
      // A name that no check has would do nothing, and nobody would know before the check is red.
      expect((await declare("contracts")).text).toContain('service says what the check "contracts" needs, and court-vision/service#5 has no check of that name now. It has: lint, contract.');
    } finally {
      github = null;
      await call("chain", { row: "registered", steps: [] });
      await putAway("registered");
    }
  });

  test("a thread says which reviews a pull request needs, and reads which are missing", async () => {
    await makeRow(db, { id: "reviewed", title: "Reviewed work" });
    github = new FakeGitHub();
    github.add("court-vision/api#5", { reviews: [{ login: "maya", state: "COMMENTED" }] });
    github.add("court-vision/docs#6", { state: "closed", merged: true, mergeSha: "4d83c21aaaa" });
    const web = { key: "docs", pr: "court-vision/docs#6", done: [], plan: "Say it" };
    const declare = (reviews?: unknown, docs: Record<string, unknown> = {}) =>
      call("chain", { row: "reviewed", steps: [{ key: "api", pr: "court-vision/api#5", done: [], plan: "Build it", reviews }, { ...web, ...docs }] });
    try {
      const { text } = await declare([{ any_of: ["reviewer-a"], why: "It is a large change." }, { any_of: ["Maya"] }], { reviews: [] });
      expect(text).toContain("     needs: a review by reviewer-a [waiting: none yet] (It is a large change.)\n     needs: a review by Maya [met: reviewed]\n");
      // A name that is misspelled never comes. Who did review stands beside it, so it shows.
      expect(text).toContain('api still misses: Review by reviewer-a. So far it was reviewed by "maya".');
      expect((await call("tree", { under: "reviewed" })).text).toContain("chain 1 of 2, waiting for reviews");
      // One that is merged by now needs no more said about it.
      expect((await declare([])).isError).toBe(false);
      expect((await declare(undefined)).text).toContain("It is missing on api.");
    } finally {
      github = null;
      await call("chain", { row: "reviewed", steps: [] });
      await putAway("reviewed");
    }
  });

  test("a chain that cannot work is refused in words, and the one before it stays", async () => {
    const mistakes: [Record<string, unknown>[], string][] = [
      [[{ pr: "backend 226" }], "is not a pull request"],
      [[{ pr: "court-vision/backend#226", after: ["nope"] }], 'waits for "nope"'],
      [
        [
          { pr: "court-vision/backend#226", after: ["runner"] },
          { pr: "court-vision/cron-runner#19", key: "runner", after: ["backend-226"] },
        ],
        "in a loop",
      ],
      [[{ pr: "court-vision/backend#226", ready: ["tests"] }], '"tests"'],
      [[{ pr: "court-vision/backend#226", done: ["ci"] }], '"ci"'],
      [[{ pr: "court-vision/backend#226" }, { pr: "court-vision/backend#226", key: "again" }], "in the chain twice"],
      [[{ pr: "court-vision/backend#226", ready: ["ci", "reviewed:maya"] }], "Say in reviews who"],
      [[{ pr: "court-vision/backend#226", reviews: [{ any_of: [] }] }], "names in any_of who can give it"],
      [[{ pr: "court-vision/backend#226", reviews: [] }, { pr: "court-vision/docs#12" }], "Nothing was changed: say in reviews which reviews each pull request needs before the merge. It is missing on docs-12."],
    ];
    for (const [steps, words] of mistakes) {
      const out = await call("chain", { row: "find-and-fix-loops-elsewhere", steps });
      expect(out.isError).toBe(true);
      expect(out.text).toContain(words);
    }
    const noRow = await call("chain", { row: "nope", steps: [{ pr: "court-vision/backend#226", reviews: [] }] });
    expect(noRow.isError).toBe(true);
    expect(noRow.text).toContain('"nope" does not exist');

    expect((await call("read", { row: "find-and-fix-loops-elsewhere", above: false })).text).toContain("(0 of 3 done)");
  });

  test("a thread is told what it has put on the owner, and when the status and the plan do not agree", async () => {
    const made = await call("write", { row: "lines", body: file("title: Lines\nstatus: On you", "## Plan\n- [ ] Rule on the flush loops\n- [ ] Try: the new clock") });
    expect(made.text).toBe('Made the row "lines", status "On you", plan 0 of 2.\nOn the owner now: "Try: the new clock".');
    const none = await call("edit", { row: "lines", old: "- [ ] Try: the new clock", new: "- [x] Try: the new clock" });
    expect(none.text).toContain('The status says "On you", and no open step of the plan is the owner\'s. Start what they have to do with "Press: "');
    // The same thing again, beside the step that is ticked, is most likely an old picture of the plan.
    const again = await call("edit", { row: "lines", new: "- [ ] Try: the new clock" });
    expect(again.text).toContain('"Try: the new clock" is in the plan as an open step and as a ticked one. If the owner has ticked it, take the open one out.');
    await putAway("lines");
  });

  test("what the owner saved on the screen is shown to a thread as a diff, in a read and in the answer to an edit", async () => {
    const row = "roster-lock";
    await call("write", { row, by: "Build roster lock", body: file("title: Roster lock\nstatus: On you", "## Plan\n- [ ] Try: the lock on a test team\n- [ ] Decide: should the lock cover trades?\n- [ ] Ship it") });
    const save = (...changes: [string, string][]) => saveSteps(db, { row, changes: changes.map(([key, note]) => ({ key, done: true, note })), by: "wemby", day: "2026-12-30" });
    await save(["0 Try: the lock on a test team", ""], ["0 Decide: should the lock cover trades?", "Yes, both ways."]);

    const DIFF = [
      "```diff",
      "- status: On you",
      "+ status: Answered",
      "- - [ ] Try: the lock on a test team",
      "- - [ ] Decide: should the lock cover trades?",
      "+ - [x] Try: the lock on a test team",
      "+ - [x] Decide: should the lock cover trades?",
      "+   - **wemby, 2026-12-30:** Yes, both ways.",
      "```",
    ].join("\n");
    const read = await call("read", { row });
    expect(read.text).toContain("status: Answered");
    expect(read.text).toMatch(/What the owner saved in this row on the screen, newest first\. It is all in the file\.\n\nVersion 2, 20\S+:\n```diff/);
    expect(read.text).toContain(DIFF);

    // An edit does not need a read first, so the first one after his save hands the thread what he did.
    const edited = await call("edit", { row, old: "- [ ] Ship it", new: "- [x] Ship it" });
    expect(edited.text).toContain("The owner saved this row on the screen since a thread last wrote it. If you have not read that yet, it is this:\nVersion 2, 20");
    expect(edited.text).toContain(DIFF);
    expect((await call("edit", { row, old: "status: Answered", new: "status: In progress" })).text).toBe(`"${row}" is now at version 4, status "In progress", plan 3 of 3.`);
    // A write names the version it read, so it is not told again.
    await ownerMove(db, { row, move: "done", seen: 4, by: "wemby" });
    expect((await call("write", { row, if_version: 5, body: file("status: Done", "## Plan\n- [x] Ship it") })).text).toBe(`"${row}" is now at version 6, status "Done", plan 1 of 1.`);
  });

  test("a thread that takes a row out of Done after the owner put it there is told so, and what it wrote is kept", async () => {
    const row = "roster-lock";
    expect((await call("tree", { under: row })).text).toBe(`- ${row}: Roster lock [Done; plan 1 of 1; v6]`);
    const over = await call("edit", { row, old: "status: Done", new: "status: On you" });
    expect(over.isError).toBe(false);
    expect(over.text).toMatch(/The row was Done by what the owner did on the screen at 20\S+, and now says "On you"\. If they have not asked for more in a thread since, set it back to Done/);
    expect((await readRow(db, row)).row.status).toBe("On you");
    expect((await call("edit", { row, old: "status: On you", new: "status: Done" })).text).toBe(`"${row}" is now at version 8, status "Done", plan 1 of 1.`);
    // A row that is saved is said to be saved, whatever fails after that, or a thread would add its line twice.
    const real = db.query;
    const asks = spyOn(db, "query").mockImplementation((text, params) => {
      if (text.includes("d.made in ('owner', 'undo')")) return Promise.reject(new Error("the database is away"));
      return real(text, params);
    });
    const quiet = spyOn(console, "error").mockImplementation(() => undefined);
    const kept = await call("edit", { row, new: "One line." });
    asks.mockRestore();
    quiet.mockRestore();
    expect(kept.isError).toBe(false);
    expect(kept.text).toContain(`"${row}" is now at version 9`);
    expect(kept.text).toContain("could not be looked up, so read the row again.");
    await putAway(row);
  });

  test("a session from before a row was a file is told how it is done now", async () => {
    const out = await connector(
      new Request(URL_, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "set", arguments: { row: "one-trigger-runner", status: "Done" } } }),
      }),
    );
    const answer = (await out.json()) as { id: number; result: { isError: boolean; content: { text: string }[] } };
    expect(answer).toMatchObject({ id: 7, result: { isError: true } });
    expect(answer.result.content[0].text).toStartWith("Nothing was changed: there is no set any more.");
    expect((await readRow(db, "one-trigger-runner")).row.status).toBe("In progress");
    // Without the token it is turned away like any other call.
    expect((await connector(new Request(URL_, { method: "POST", body: "{}" }))).status).toBe(401);
  });

  test("an empty list removes the chain", async () => {
    const out = await call("chain", { row: "find-and-fix-loops-elsewhere", steps: [] });
    expect(out.text).toContain("has no merge chain now");
    expect(out.text).toContain("merge chain: none");
    expect((await call("tree", { under: "find-and-fix-loops-elsewhere" })).text).not.toContain("chain");
  });

  test("an archived row leaves the tree with the rows under it", async () => {
    await putAway("one-trigger-runner");
    expect((await call("tree")).text).toContain("no rows yet");
    expect((await call("tree", { include_archived: true })).text).toContain("archived");
    await call("edit", { row: "one-trigger-runner", old: "archived: true\n", new: "" });
    expect((await call("tree")).text).toContain("find-and-fix-loops-elsewhere");
  });

  test("a failure on Backboard's side does not leak its details", async () => {
    const broken = createConnector(
      async () => {
        throw new Error("password=hunter2 connection refused");
      },
      { BACKBOARD_CONNECTOR_TOKEN: TOKEN },
    );
    const c = new Client({ name: "test", version: "0.0.0" });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(URL_), {
        authProvider: { token: async () => TOKEN },
        fetch: async (input, init) => broken(new Request(input as string | URL, init)),
      }),
    );
    const original = console.error;
    console.error = () => undefined;
    try {
      const result = await c.callTool({ name: "tree", arguments: {} });
      const body = JSON.stringify(result.content);
      expect(result.isError).toBe(true);
      expect(body).not.toContain("hunter2");
      expect(body).toContain("failed on its own side");
    } finally {
      console.error = original;
    }
  });
});
