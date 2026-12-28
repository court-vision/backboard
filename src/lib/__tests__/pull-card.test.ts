import { beforeEach, describe, expect, test } from "bun:test";

import { advance, declareChain, prAt, type StepInput } from "../chain";
import type { Db } from "../db";
import { GitHubError } from "../github";
import { pullCard, type PullCard } from "../pull-card";
import { setRow, writeDoc } from "../store";
import { FakeGitHub, openThreads, red, failedRun } from "./fake-github";
import { testDb } from "./pglite";

const API = { repo: "acme/api", pr: 7 };

let db: Db;
let gh: FakeGitHub;

beforeEach(async () => {
  db = await testDb();
  gh = new FakeGitHub();
  await setRow(db, { id: "work", title: "The work" });
});

const declare = async (row = "work", input: Partial<StepInput> = {}) => {
  await declareChain(db, { row, steps: [{ key: "api", pr: "acme/api#7", ...input }] });
  await advance(db, gh, row);
};
const card = async (name = API) => (await pullCard(db, gh, name)) as PullCard;

describe("a link to a pull request", () => {
  test("is told by its address, also when it leads to a page of the pull request", () => {
    expect(prAt("https://github.com/acme/api/pull/7")).toEqual(API);
    expect(prAt("https://github.com/acme/api/pull/7/files?w=1#diff-1")).toEqual(API);
    expect(prAt("http://GitHub.com/acme/api/pull/7#issuecomment-1")).toEqual(API);
    for (const other of ["https://github.com/acme/api", "https://github.com/acme/api/issues/7", "https://github.com/acme/api/pull/0", "https://example.com/acme/api/pull/7", "https://github.com/acme/api/pulls", "acme/api#7", "/r/work", ""]) {
      expect(prAt(other)).toBeNull();
    }
  });
});

describe("the card of a pull request that a merge chain has", () => {
  test("is what is kept with its step, and GitHub is not asked again", async () => {
    gh.add("acme/api#7", { title: "Add the route", body: "People can now see it.\n\nDetails.", reviews: [{ login: "reviewer-a", state: "APPROVED" }], threads: openThreads(1, "reviewer-a").map((thread) => ({ ...thread, resolved: true })) });
    await declare();
    const before = { ...gh.reads };
    expect(await card({ repo: "Acme/API", pr: 7 })).toMatchObject({
      ...API,
      title: "Add the route",
      summary: "People can now see it.",
      look: "ready",
      word: "Ready",
      why: null,
      row: { id: "work", title: "The work" },
      facts: { additions: 40, deletions: 2, files: 3, reviewers: [{ login: "reviewer-a", said: "approved", open: 0, resolved: 1 }] },
    });
    expect(gh.reads).toEqual(before);
    expect(await pullCard(db, null, API)).toMatchObject({ word: "Ready" }); // and no token is needed
  });

  test("says Merged of a step that is done", async () => {
    gh.add("acme/api#7", { merged: true, state: "closed", mergeSha: "abc", deployments: [{ environment: "production", state: "success" }] });
    await declare();
    expect(await card()).toMatchObject({ look: "done", word: "Merged", why: null });
  });

  test("says why it cannot go on, but for what its checks and reviews say beside it", async () => {
    const pull = gh.add("acme/api#7", { ci: red(failedRun("test", 1, "2026-12-14T00:00:00Z")), threads: openThreads(2) });
    await declare();
    expect(await card()).toMatchObject({ look: "bad", word: "Blocked", why: null });
    pull.mergeable = false;
    await advance(db, gh, "work");
    expect(await card()).toMatchObject({ look: "bad", word: "Blocked", why: "Pull request: conflicts with its base branch" });
  });

  test("says why a deploy that failed did", async () => {
    gh.add("acme/api#7", { merged: true, state: "closed", mergeSha: "abc", deployments: [{ environment: "production", state: "failure" }] });
    await declare();
    const { look, word, why } = await card();
    expect({ look, word }).toEqual({ look: "bad", word: "Failed" });
    expect(why).toStartWith("Deploy: ");
  });

  test("says why a deploy is stuck, also when the merge went past a failed check", async () => {
    const pull = gh.add("acme/api#7", { ci: red(failedRun("test", 1, "2026-12-14T00:00:00Z")) });
    await declare();
    Object.assign(pull, { merged: true, state: "closed", mergeSha: "abc", about: { ...pull.about, mergedAt: "2026-12-14T01:00:00Z" } });
    await advance(db, gh, "work");
    const { look, word, why } = await card();
    expect({ look, word }).toEqual({ look: "bad", word: "Deploy stuck" });
    expect(why).toContain("nothing new has come in");
  });

  test("says that a reviewer wants changes while the list of reviews has their earlier word", async () => {
    const pull = gh.add("acme/api#7", { reviews: [{ login: "alice", state: "APPROVED" }] });
    await declare("work", { ready: ["ci"], reviews: [{ any_of: ["alice"] }] });
    pull.reviews = [{ login: "alice", state: "CHANGES_REQUESTED" }];
    gh.broken.add("threads");
    await advance(db, gh, "work");
    expect(await card()).toMatchObject({ look: "bad", word: "Blocked", why: "Review by alice: asks for changes", facts: { reviewers: [{ login: "alice", said: "approved" }] } });
  });

  test("comes from the chain that was read last when two have it", async () => {
    gh.add("acme/api#7");
    await setRow(db, { id: "later", title: "The later work" });
    await declare();
    await declare("later");
    expect((await card()).row).toEqual({ id: "later", title: "The later work" });
    await advance(db, gh, "work");
    expect((await card()).row).toEqual({ id: "work", title: "The work" });
  });
});

describe("the card of any other pull request", () => {
  beforeEach(async () => {
    await writeDoc(db, { row: "work", body: "It came after [the route](https://github.com/acme/api/pull/7/files)." });
  });

  test("is there only for one that Backboard leads to", async () => {
    for (const name of ["acme/api#70", "acme/api#8", "acme/web#7", "acme/web.app#7"]) gh.add(name);
    gh.add("acme/api#7");
    expect(await card()).toMatchObject({ word: "Open" });
    expect(await card({ repo: "Acme/API", pr: 7 })).toMatchObject({ word: "Open" });
    await writeDoc(db, { row: "work", body: "Moved to https://github.com/acme/api/pull/70 and https://github.com/acme/webXapp/pull/7, not acme/api#8." });
    expect(await card({ repo: "acme/api", pr: 70 })).toMatchObject({ word: "Open" });
    expect(await card()).toMatchObject({ word: "Open" }); // an earlier version of a doc can still be read
    const reads = { ...gh.reads };
    for (const name of [{ repo: "acme/api", pr: 8 }, { repo: "acme/web", pr: 7 }, { repo: "acme/web.app", pr: 7 }]) {
      expect(await pullCard(db, gh, name)).toBeNull();
    }
    expect(gh.reads).toEqual(reads);
  });

  test("is there for one that a doc only names, when a chain has its repository", async () => {
    for (const name of ["acme/api#7", "acme/api#8", "acme/api#80", "acme/web#8"]) gh.add(name);
    await setRow(db, { id: "names", title: "Names" });
    await writeDoc(db, { row: "names", body: "First api#8, then web#8." });
    expect(await card({ repo: "acme/api", pr: 8 })).toBeNull();
    await declare();
    expect(await card({ repo: "acme/api", pr: 8 })).toMatchObject({ word: "Open", row: null });
    for (const name of [{ repo: "acme/api", pr: 80 }, { repo: "acme/web", pr: 8 }]) expect(await card(name)).toBeNull();
  });

  test("is read from GitHub, and nothing of it is kept", async () => {
    gh.add("acme/api#7", { title: "Add  the route", body: "People can now see it.", ci: red(failedRun("test", 1, "2026-12-14T00:00:00Z")) });
    const said = await card();
    expect(said).toMatchObject({ ...API, title: "Add the route", summary: "People can now see it.", look: "idle", word: "Open", why: null, row: null });
    expect(said.facts?.ci?.map((check) => check.state)).toEqual(["passed", "failed"]);
    expect(await db.query(`select 1 from chain_steps`)).toEqual([]);
  });

  test("also when a chain has it that GitHub was never read for", async () => {
    gh.add("acme/api#7");
    await declareChain(db, { row: "work", steps: [{ pr: "acme/api#7" }] });
    expect(await card()).toMatchObject({ word: "Open", row: null });
  });

  test("says how it stands there", async () => {
    const pull = gh.add("acme/api#7", { draft: true });
    expect(await card()).toMatchObject({ look: "idle", word: "Draft" });
    Object.assign(pull, { draft: false, mergeable: false });
    expect(await card()).toMatchObject({ look: "idle", word: "Open", why: "Conflicts with its base branch" });
    Object.assign(pull, { state: "closed", mergeable: null });
    expect(await card()).toMatchObject({ look: "idle", word: "Closed", why: null });
    pull.merged = true;
    expect(await card()).toMatchObject({ look: "done", word: "Merged" });
  });

  test("leaves out only the part that could not be read", async () => {
    gh.add("acme/api#7");
    gh.broken.add("ci");
    expect(await card()).toMatchObject({ word: "Open", facts: { ci: null, reviewers: [], additions: 40 } });
  });

  test("is not there without the pull request, without a token, or while GitHub is away", async () => {
    expect(await pullCard(db, gh, API)).toBeNull();
    expect(await pullCard(db, null, API)).toBe("no token");
    gh.down = true;
    expect(pullCard(db, gh, API)).rejects.toThrow(GitHubError);
  });
});
