import { beforeAll, describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

import { createConnector, INSTRUCTIONS } from "../connector";
import { connectorTokens, refuse } from "../connector-auth";
import type { Db } from "../db";
import { readPass } from "../image-pass";
import { ownerMove } from "../store";
import { FakeGitHub, failedRun, red } from "./fake-github";
import { testDb } from "./pglite";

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
    expect(tools.map((tool) => tool.name).sort()).toEqual(["chain", "edit", "image", "read", "search", "set", "tree", "write"]);
    const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
    expect(byName.tree.annotations?.readOnlyHint).toBe(true);
    expect(byName.read.annotations?.readOnlyHint).toBe(true);
    expect(byName.set.annotations?.readOnlyHint).toBe(false);
    expect((byName.set.inputSchema.properties as Record<string, unknown>).on_you).toBeDefined();
    expect(byName.read.inputSchema.required).toEqual(["row"]);
    expect(byName.search.annotations?.readOnlyHint).toBe(true);
    expect(byName.search.inputSchema.required).toEqual(["query"]);
    // A session of Claude Code is handed only the first 4,096 characters of the text, so what sends a thread to search has to be in them.
    expect(INSTRUCTIONS.slice(0, 4096)).toContain("Search before you ask the owner");
    expect(byName.chain.annotations?.readOnlyHint).toBe(false);
    expect(byName.chain.inputSchema.required).toEqual(["row", "steps"]);
    // The text is all that keeps a chain's checks in shape, so it has to name each one.
    for (const word of ['"ci"', '"threads"', "- reviews:", "- any_of:", "**Verdict:** fix first", '"deployed"', '"deployed:<environment>"', "Merge chain:", "- plan:", "A step can also be a wait", "A wait holds nothing", "first paragraph of its description", "why the owner should care", "plain prose", "No file paths", "three sections", "Later and Done stay closed", "What the owner does on the screen", "stays off", "Leave the status as he marked it", "read your row before you write to it", "marked d2", "leave colors, themes and fonts out", "write and edit say whether each diagram drew", "Call image and it says how"]) {
      expect(INSTRUCTIONS).toContain(word);
    }
  });

  test("tree on an empty board says how to start", async () => {
    const out = await call("tree");
    expect(out.isError).toBe(false);
    expect(out.text).toContain("no rows yet");
  });

  test("a thread makes its rows, writes docs, and a child reads the docs above it", async () => {
    const top = await call("set", { title: "One trigger runner", status: "In progress", by: "Coordinator" });
    expect(top.isError).toBe(false);
    expect(top.text).toContain('Created the row "one-trigger-runner"');

    const child = await call("set", {
      title: "Find and fix loops elsewhere",
      parent: "one-trigger-runner",
      status: "Waiting",
      waiting_on: "the first night after the merge, until 9 AM",
      on_you: ["Rule on the two flush loops in the backend: keep or move"],
      thread_url: "https://claude.ai/thread/abc",
    });
    expect(child.text).toContain("status: Waiting");
    expect(child.text).toContain("  - Rule on the two flush loops in the backend: keep or move");
    expect(child.text).toContain("parent: one-trigger-runner");

    const wrote = await call("write", {
      row: "one-trigger-runner",
      if_version: 0,
      body: "Rules the owner set go here.\n\n## Plan\n\n- [x] The bus\n- [ ] Timed events\n- [ ] Loops elsewhere\n\n## Rules\n\nNo no-op calls.",
    });
    expect(wrote.text).toBe('The doc of "one-trigger-runner" is now version 1 (plan 1 of 3).');

    const found = await call("search", { query: "no-op calls" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("1 row. Each shows");
    expect(found.text).toContain("- one-trigger-runner: One trigger runner [In progress]\n    Rules: No no-op calls.");
    expect((await call("search", { query: "flush loops" })).text).toContain(
      "- find-and-fix-loops-elsewhere: Find and fix loops elsewhere [Waiting; under one-trigger-runner]\n    On you: Rule on the two flush loops",
    );
    const closest = await call("search", { query: "flush loops zebra" });
    expect(closest.text).toContain("No row has all of the words");
    expect(closest.text).toContain("    does not have: zebra");
    expect((await call("search", { query: "zebra" })).text).toContain("No row has any of these words: zebra.");
    expect((await call("search", { query: "x" })).isError).toBe(true);

    await call("write", { row: "find-and-fix-loops-elsewhere", body: "## PR chain\n\n1. court-vision/backend#1 the thing (draft)" });

    const read = await call("read", { row: "find-and-fix-loops-elsewhere" });
    expect(read.isError).toBe(false);
    // The parent's doc comes first, then the row's own.
    const parentAt = read.text.indexOf('<doc row="one-trigger-runner" version="1"');
    const ownAt = read.text.indexOf('<doc row="find-and-fix-loops-elsewhere" version="1"');
    expect(parentAt).toBeGreaterThan(-1);
    expect(ownAt).toBeGreaterThan(parentAt);
    expect(read.text).toContain("No no-op calls.");
    expect(read.text).toContain("waiting_on: the first night after the merge, until 9 AM");
    expect(read.text).toContain("No rows under this one.");
    expect(read.text).toContain("merge chain: none");

    const own = await call("read", { row: "find-and-fix-loops-elsewhere", above: false });
    expect(own.text).not.toContain('<doc row="one-trigger-runner"');

    const tree = await call("tree");
    expect(tree.text.split("\n")).toEqual([
      "- one-trigger-runner: One trigger runner [In progress; plan 1 of 3; doc v1]",
      "  - find-and-fix-loops-elsewhere: Find and fix loops elsewhere [Waiting (the first night after the merge, until 9 AM); 1 on the owner; doc v1]",
    ]);
    const under = await call("tree", { under: "find-and-fix-loops-elsewhere" });
    expect(under.text).toStartWith("- find-and-fix-loops-elsewhere:");
  });

  test("a child ticks a step in its parent's plan and adds one", async () => {
    const ticked = await call("edit", { row: "one-trigger-runner", old: "- [ ] Timed events", new: "- [x] Timed events" });
    expect(ticked.text).toBe('The doc of "one-trigger-runner" is now version 2 (plan 2 of 3).');
    const added = await call("edit", {
      row: "one-trigger-runner",
      old: "- [ ] Loops elsewhere",
      new: "- [ ] Loops elsewhere\n- [ ] Pre-game per team",
    });
    expect(added.text).toContain("version 3 (plan 2 of 4)");
    const appended = await call("edit", { row: "one-trigger-runner", new: "## Lessons\n\nRead the column type." });
    expect(appended.text).toContain("version 4");

    const old = await call("read", { row: "one-trigger-runner", version: 1 });
    expect(old.text).toContain("as it was at version 1 (the newest is 4)");
    expect(old.text).toContain("- [ ] Timed events");
    const missing = await call("read", { row: "one-trigger-runner", version: 9 });
    expect(missing.isError).toBe(true);
  });

  test("a write or an edit says how the doc's diagrams came out, and saves the doc either way", async () => {
    const made = await call("set", { title: "Draw it" });
    expect(made.text).toContain('Created the row "draw-it"');
    const wrote = await call("write", { row: "draw-it", body: "How it flows:\n\n```d2\ncron -> platform -> db\n```" });
    expect(wrote.isError).toBe(false);
    expect(wrote.text).toBe('The doc of "draw-it" is now version 1.\nIts diagram drew.');

    const broke = await call("edit", { row: "draw-it", old: "platform -> db", new: "platform -> " });
    expect(broke.isError).toBe(false);
    expect(broke.text).toBe(
      'The doc of "draw-it" is now version 2.\nThe diagram that opens on line 3 did not draw, so the screen shows its source and the error instead: line 4: connection missing destination.',
    );
    const read = await call("read", { row: "draw-it", above: false });
    expect(read.text).toContain("```d2\ncron -> platform -> \n```");
    await call("set", { row: "draw-it", archived: true });
  }, 30_000);

  test("a thread adds an image from its shell, and a write says whether the doc's images show", async () => {
    const help = await call("image", { by: "A thread" });
    expect(help.isError).toBe(false);
    const [send, fetchIt] = help.text.split("\n").filter((line) => line.startsWith("curl "));
    expect(send).toEndWith("--data-binary @shot.png http://backboard.test/image");
    expect(fetchIt).toEndWith("-o shot.png http://backboard.test/image/<id>");
    const token = /Bearer ([^"]+)/.exec(send)![1];
    const env = { BACKBOARD_CONNECTOR_TOKEN: TOKEN };
    expect(readPass(new Request("http://backboard.test/image", { headers: { authorization: `Bearer ${token}` } }), env)?.by).toBe("A thread");
    // The pass opens the images and not the connector.
    expect(refuse(new Request(URL_, { method: "POST", headers: { authorization: `Bearer ${token}` } }), env)?.status).toBe(401);

    await call("set", { id: "with-image", title: "With an image" });
    const wrote = await call("write", { row: "with-image", body: "![The mock he picked](/tmp/mock.png)" });
    expect(wrote.isError).toBe(false);
    expect(wrote.text).toContain("is now version 1.\nThe image on line 1 does not show");
    expect((await call("search", { query: "mock picked" })).text).toContain("- with-image: With an image");
    await call("set", { row: "with-image", archived: true });
  });

  test("setting fields changes only what was passed, and empty values clear", async () => {
    const out = await call("set", { row: "find-and-fix-loops-elsewhere", status: "Done", waiting_on: "", on_you: [] });
    expect(out.text).toContain("status: Done");
    expect(out.text).not.toContain("waiting_on:");
    expect(out.text).toContain("on_you: nothing");
    expect(out.text).toContain("thread_url: https://claude.ai/thread/abc");
    expect(out.text).toContain("title: Find and fix loops elsewhere");

    const moved = await call("set", { row: "find-and-fix-loops-elsewhere", parent: "" });
    expect(moved.text).toContain("parent: none (top level)");
    await call("set", { row: "find-and-fix-loops-elsewhere", parent: "one-trigger-runner" });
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

    const cycle = await call("set", { row: "one-trigger-runner", parent: "find-and-fix-loops-elsewhere" });
    expect(cycle.isError).toBe(true);

    const untitled = await call("set", { status: "Done" });
    expect(untitled.isError).toBe(true);

    const still = await call("read", { row: "one-trigger-runner", above: false });
    expect(still.text).toContain('version="4"');
    expect(still.text).toContain("parent: none (top level)");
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
    // The row's other fields are as they were, apart from who wrote last.
    expect(read.text).toContain("status: Done");
    expect(read.text).toContain("by Loops thread");
  });

  test("declaring a chain reads GitHub at once, so what is already merged shows as merged, and merges nothing", async () => {
    await call("set", { id: "tool", title: "The tool", parent: "one-trigger-runner" });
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
    await call("set", { id: "waiting", title: "Waiting work" });
    await call("set", { id: "first", title: "Work that goes first" });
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
    for (const row of ["waiting", "first"]) await call("set", { row, archived: true });
  });

  test("a thread says which check needs another step, and read says it back", async () => {
    await call("set", { id: "registered", title: "A new service" });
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
      await call("set", { row: "registered", archived: true });
    }
  });

  test("a thread says which reviews a pull request needs, and reads which are missing", async () => {
    await call("set", { id: "reviewed", title: "Reviewed work" });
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
      await call("set", { row: "reviewed", archived: true });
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

  test("on_you lines that Backboard writes about a chain are not a thread's to set", async () => {
    const out = await call("set", {
      row: "find-and-fix-loops-elsewhere",
      on_you: ["Merge chain: court-vision/backend#226 is blocked. made up", "Look at the plan"],
    });
    expect(out.text).toContain("  - Look at the plan");
    expect(out.text).not.toContain("made up");
    await call("set", { row: "find-and-fix-loops-elsewhere", on_you: [] });
  });

  test("a thread is told which of its lines do not say what they ask for, and they are kept", async () => {
    const row = "find-and-fix-loops-elsewhere";
    const out = await call("set", { row, on_you: ["Try: the new clock on a quiet night", "Rule on the flush loops", "Press the button"] });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Not sorted in the owner\'s list: "Rule on the flush loops", "Press the button". Send on_you again');
    expect(out.text).toContain("  - Try: the new clock on a quiet night\n  - Rule on the flush loops\n");
    const sorted = await call("set", { row, on_you: ["Try: the new clock on a quiet night", "Decide: keep or move the flush loops"] });
    expect(sorted.text).not.toContain("Not sorted");
    // Only a call that sends the list is told.
    await call("set", { row, on_you: ["Rule on the flush loops"] });
    expect((await call("set", { row, status: "On you" })).text).not.toContain("Not sorted");
    await call("set", { row, on_you: [] });
  });

  test("what the owner did on the screen is shown to a thread, and outlasts a thread's old picture of the row", async () => {
    await call("set", {
      title: "Roster lock",
      status: "On you",
      on_you: ["Try the lock on a test team.", "Say whether the lock should cover trades."],
      by: "Build roster lock",
    });
    await ownerMove(db, { row: "roster-lock", move: "tick", line: "Say whether the lock should cover trades.", by: "wemby" });

    // A thread that still holds the old list sends it again: the ticked line stays off, and it is told why.
    const stale = await call("set", {
      row: "roster-lock",
      on_you: ["Try the lock on a test team.", "Say whether the lock should cover trades."],
    });
    expect(stale.isError).toBe(false);
    expect(stale.text).toContain('Left out of on_you: "Say whether the lock should cover trades."');
    expect(stale.text).toContain("on_you:\n  - Try the lock on a test team.\nticked off by the owner on the screen");
    expect(stale.text).toContain("  - Say whether the lock should cover trades. (20");

    await ownerMove(db, { row: "roster-lock", move: "done", by: "wemby" });
    const read = await call("read", { row: "roster-lock" });
    expect(read.text).toContain("status: Done\nowner: wemby marked this row Done on the screen at 20");
    expect(read.text).toContain('Before that the status was "On you". His mark stands');
    expect(read.text).toContain("on_you: nothing");
    expect((await call("tree", { under: "roster-lock" })).text).toContain("[Done; marked Done by the owner; no doc]");

    // Another status is written, with a plain warning, and every later read still shows what he did.
    const over = await call("set", { row: "roster-lock", status: "On you", on_you: ["Try the lock on a test team."], by: "Build roster lock" });
    expect(over.isError).toBe(false);
    expect(over.text).toContain('and this call set the status to "On you". His mark stands unless he has asked for more work');
    expect(over.text).toContain("status: On you");
    expect(over.text).toContain("on_you: nothing");
    const after = await call("read", { row: "roster-lock" });
    expect(after.text).toContain('Since then "Build roster lock" set the status to "On you"');
    expect(after.text).toContain("set the status back to Done");
    expect((await call("tree", { under: "roster-lock" })).text).not.toContain("marked Done by the owner");
    // Once the row says Done again, nothing is left to weigh, and the read says no more about it.
    expect((await call("set", { row: "roster-lock", status: "Done" })).text).not.toContain("owner:");
    await call("set", { row: "roster-lock", archived: true });
  });

  test("an empty list removes the chain", async () => {
    const out = await call("chain", { row: "find-and-fix-loops-elsewhere", steps: [] });
    expect(out.text).toContain("has no merge chain now");
    expect(out.text).toContain("merge chain: none");
    expect((await call("tree", { under: "find-and-fix-loops-elsewhere" })).text).not.toContain("chain");
  });

  test("an archived row leaves the tree with the rows under it", async () => {
    await call("set", { row: "one-trigger-runner", archived: true });
    expect((await call("tree")).text).toContain("no rows yet");
    expect((await call("tree", { include_archived: true })).text).toContain("archived");
    await call("set", { row: "one-trigger-runner", archived: false });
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
