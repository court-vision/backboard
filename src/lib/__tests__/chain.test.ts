import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  advance,
  checkSteps,
  declareChain,
  inOrder,
  MAX_PLAN,
  parsePr,
  prName,
  readChain,
  readChains,
  startChain,
  stepsFor,
  stopChain,
  type StepInput,
} from "../chain";
import { chainStatus } from "../chain-status";
import type { Db } from "../db";
import { follow } from "../live";
import { readRow, setRow, UserError } from "../store";
import { FakeGitHub, openThreads } from "./fake-github";
import { testDb } from "./pglite";

const PROD = "court-vision / production";

/** The merge of Dec 14: the backend first, then three that wait only for it. */
const DEC_14: StepInput[] = [
  { key: "api", pr: "court-vision/backend#226" },
  { key: "cron", pr: "court-vision/cron-runner#19", after: ["api"] },
  { key: "dp", pr: "court-vision/data-platform#121", after: ["api"] },
  { key: "web", pr: "https://github.com/court-vision/frontend/pull/187", after: ["api"], done: ["deployed:Production"] },
];

let db: Db;
let gh: FakeGitHub;

beforeEach(async () => {
  db = await testDb();
  gh = new FakeGitHub();
  await setRow(db, { id: "work", title: "Work" });
  gh.add("court-vision/backend#226");
  gh.add("court-vision/cron-runner#19");
  gh.add("court-vision/data-platform#121");
  gh.add("court-vision/frontend#187");
});

const states = async (row = "work") =>
  Object.fromEntries(((await readChain(db, row))?.steps ?? []).map((step) => [step.key, step.state]));
const step = async (key: string, row = "work") => (await readChain(db, row))!.steps.find((s) => s.key === key)!;
/** How far the chain on "work" is, as the list of rows counts it. */
const counted = async () => {
  const { done, total } = chainStatus((await readChains(db)).get("work")!, prName);
  return { done, total };
};
const onYou = async (row = "work") => (await readRow(db, row)).row.onYou;
const deploy = (name: string, state: string, environment = PROD) => {
  gh.pulls.get(name)!.deployments = [{ environment, state }];
};

/** The reads after `pulls` pull requests were each read once more, and no deploy was. */
const readOnceMore = (before: FakeGitHub["reads"], pulls: number): FakeGitHub["reads"] => ({
  pull: before.pull + pulls,
  ci: before.ci + pulls,
  reviews: before.reviews + pulls,
  commenters: before.commenters + pulls,
  reactions: before.reactions + pulls,
  threads: before.threads + pulls,
  deployments: before.deployments,
});

describe("declaring a chain", () => {
  test("a pull request is named as owner/repo#n or by its URL", () => {
    expect(parsePr("court-vision/backend#226")).toEqual({ repo: "court-vision/backend", pr: 226 });
    expect(parsePr(" https://github.com/court-vision/cv-core/pull/9/files ")).toEqual({ repo: "court-vision/cv-core", pr: 9 });
    for (const bad of ["backend#226", "court-vision/backend", "court-vision/backend#0", "https://example.com/a/b/pull/1", "#12"]) {
      expect(() => parsePr(bad)).toThrow(UserError);
    }
  });

  test("keys, checks and the way to merge get their defaults", () => {
    const [first, second] = checkSteps([
      { pr: "court-vision/backend#226" },
      { pr: "court-vision/cron-runner#19", after: [" Backend-226 "], ready: ["ci", "reviewed:coderabbitai"], done: [], method: "squash" },
    ]);
    expect(first).toEqual({ key: "backend-226", repo: "court-vision/backend", pr: 226, after: [], ready: ["ci", "threads"], needs: [], done: ["deployed"], method: "merge", plan: null });
    expect(second).toMatchObject({ key: "cron-runner-19", after: ["backend-226"], ready: ["ci", "reviewed:coderabbitai"], done: [], method: "squash" });
  });

  test("a step says the plan step it belongs to, in a line", async () => {
    const [said, unsaid] = checkSteps([
      { key: "a", pr: "o/r#1", plan: " Step 2: prices\n  on the roster " },
      { key: "b", pr: "o/r#2", plan: "   " },
    ]);
    expect(said).toMatchObject({ plan: "Step 2: prices on the roster" });
    expect(unsaid).toMatchObject({ plan: null });
    // A write-up belongs in the doc, not on a step.
    expect(() => checkSteps([{ key: "a", pr: "o/r#1", plan: "x".repeat(MAX_PLAN + 1) }])).toThrow(/Step "a": plan is 201 characters/);

    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", plan: "Step 1: the route" }] });
    expect(await step("api")).toMatchObject({ plan: "Step 1: the route", title: null, summary: null });
    // Declared again, the words are the ones given now.
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", plan: "Step 1: the route and its test" }] });
    expect(await step("api")).toMatchObject({ plan: "Step 1: the route and its test" });
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226" }] });
    expect(await step("api")).toMatchObject({ plan: null });
  });

  test("a chain that could never run is refused, in words", () => {
    const a = { key: "a", pr: "o/r#1" };
    expect(() => checkSteps([a, { key: "a", pr: "o/r#2" }])).toThrow(/Two steps have the key "a"/);
    expect(() => checkSteps([a, { key: "b", pr: "O/R#1" }])).toThrow(/in the chain twice/);
    expect(() => checkSteps([{ ...a, after: ["a"] }])).toThrow(/waits for itself/);
    expect(() => checkSteps([{ ...a, after: ["zz"] }])).toThrow(/no step with that key/);
    expect(() => checkSteps([{ ...a, after: ["b"] }, { key: "b", pr: "o/r#2", after: ["a"] }])).toThrow(/in a loop/);
    expect(() => checkSteps([{ ...a, ready: ["deployed"] }])).toThrow(/Step "a": "deployed" is not a ready check/);
    expect(() => checkSteps([{ ...a, method: "fast-forward" }])).toThrow(/not a way to merge/);
    expect(() => checkSteps([{ key: "Bad Key", pr: "o/r#1" }])).toThrow(/cannot be a step's key/);
    expect(() => checkSteps(Array.from({ length: 31 }, (_, n) => ({ pr: `o/r#${n + 1}` })))).toThrow(/at most 30/);
  });

  test("steps come out with every step after the ones it waits for", () => {
    const order = inOrder([
      { key: "c", after: ["b"] },
      { key: "a", after: [] },
      { key: "b", after: ["a"] },
      { key: "d", after: [] },
    ]).map((s) => s.key);
    expect(order.indexOf("a")).toBeLessThan(order.indexOf("b"));
    expect(order.indexOf("b")).toBeLessThan(order.indexOf("c"));
    expect(order).toHaveLength(4);
  });

  test("it is stored on the row, in the order given, and counted", async () => {
    expect(await readChain(db, "work")).toBeNull();
    const { chain, stopped } = await declareChain(db, { row: "work", steps: DEC_14, by: "a thread" });
    expect(stopped).toBe(false);
    expect(chain?.steps.map((s) => s.key)).toEqual(["api", "cron", "dp", "web"]);
    expect(chain?.steps[3]).toMatchObject({ repo: "court-vision/frontend", pr: 187, after: ["api"], done: ["deployed:Production"], state: "pending" });
    expect(chain?.startedAt).toBeNull();
    expect(await counted()).toEqual({ done: 0, total: 4 });
    expect((await readRow(db, "work")).row.updatedBy).toBe("a thread");
  });

  test("a row that does not exist is the caller's mistake, and an empty list removes the chain", async () => {
    await expect(declareChain(db, { row: "nope", steps: DEC_14 })).rejects.toThrow(UserError);
    await declareChain(db, { row: "work", steps: DEC_14 });
    expect((await declareChain(db, { row: "work", steps: [] })).chain).toBeNull();
    expect(await readChain(db, "work")).toBeNull();
  });
});

describe("running a chain", () => {
  beforeEach(async () => {
    await declareChain(db, { row: "work", steps: DEC_14 });
  });

  test("before the owner starts it, the facts are read and nothing is merged", async () => {
    const result = await advance(db, gh, "work");
    expect(result.merged).toEqual([]);
    expect(gh.merges).toEqual([]);
    expect(await states()).toEqual({ api: "ready", cron: "pending", dp: "pending", web: "pending" });
    expect((await step("api")).note).toBe("every check passed");
    expect((await step("cron")).note).toBe("After: waits for api");
    // A step that waits still shows what its own checks say.
    expect((await step("cron")).checks.map((v) => `${v.check}:${v.state}`)).toEqual(["after:waiting", "ci:met", "threads:met"]);
    expect(await onYou()).toEqual([]);
  });

  test("pull requests merged before the chain was declared count as done before anyone starts it", async () => {
    // A row's chain can name work that is already merged, beside what is still open.
    gh.add("court-vision/backend#200", { state: "closed", merged: true, mergeSha: "m200", title: "Add the route" });
    gh.add("court-vision/backend#201", { state: "closed", merged: true, mergeSha: "m201" });
    await declareChain(db, {
      row: "work",
      steps: [
        { key: "one", pr: "court-vision/backend#200", done: [] },
        { key: "two", pr: "court-vision/backend#201", after: ["one"], done: [] },
        { key: "three", pr: "court-vision/backend#226", done: [] },
      ],
    });
    expect(await counted()).toEqual({ done: 0, total: 3 });
    // The read made when a chain is declared: the owner has pressed nothing.
    const result = await advance(db, gh, "work");
    expect(result.merged).toEqual([]);
    expect(gh.mergeAttempts).toBe(0);
    expect(await states()).toEqual({ one: "done", two: "done", three: "ready" });
    expect(await counted()).toEqual({ done: 2, total: 3 });
    expect((await readChain(db, "work"))!.startedAt).toBeNull();
    expect(await onYou()).toEqual([]);
  });

  test("a call with a deadline stops starting steps once it has passed, and says which it left", async () => {
    await declareChain(db, { row: "work", steps: DEC_14 });
    // Out of time before the first step: nothing is read, and every step is named.
    const late = await advance(db, gh, "work", "all", { deadline: Date.now() - 1 });
    expect(gh.reads.pull).toBe(0);
    expect(late.errors).toEqual([
      "court-vision/backend#226: not read: this call ran out of time",
      "court-vision/cron-runner#19: not read: this call ran out of time",
      "court-vision/data-platform#121: not read: this call ran out of time",
      "court-vision/frontend#187: not read: this call ran out of time",
    ]);
    expect((await step("api")).checkedAt).toBeNull();
    // The time runs out while the first step is being read: that step is finished, the rest are left.
    let deadline = Date.now() + 60_000;
    const pull = gh.pull.bind(gh);
    gh.pull = async (repo, pr) => {
      const out = await pull(repo, pr);
      deadline = Date.now() - 1;
      return out;
    };
    const cut = await advance(db, gh, "work", "all", {
      get deadline() {
        return deadline;
      },
    });
    expect(gh.reads.pull).toBe(1);
    expect(cut.errors.map((line) => line.split(":")[0])).toEqual(["court-vision/cron-runner#19", "court-vision/data-platform#121", "court-vision/frontend#187"]);
    expect(await states()).toEqual({ api: "ready", cron: "pending", dp: "pending", web: "pending" });
    expect((await step("api")).checkedAt).not.toBeNull();
    expect((await step("cron")).checkedAt).toBeNull();
  });

  test("a read takes the pull request's title and the opening of its description, and declaring again does not lose them", async () => {
    const pull = gh.pulls.get("court-vision/backend#226")!;
    pull.title = "  Serve the win chance on each snapshot ";
    pull.body = "## What this does\n\nWemby's game now shows the home side's **chance to win** as the score moves.\n\n## How\n\n- `services/win_chance.py`";
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226" }] });
    expect(await step("api")).toMatchObject({ title: null, summary: null });
    await advance(db, gh, "work");
    const words = { title: "Serve the win chance on each snapshot", summary: "Wemby's game now shows the home side's chance to win as the score moves." };
    expect(await step("api")).toMatchObject(words);
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", plan: "Step 1: the route" }] });
    expect(await step("api")).toMatchObject({ ...words, plan: "Step 1: the route" });
    // A read that fails leaves them as they were.
    gh.down = true;
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject(words);
    gh.down = false;
    // The description is the pull request's, so the screen follows an edit of it, and shows none when the opening is gone.
    pull.body = "The win chance now also shows on finished games.";
    await advance(db, gh, "work");
    expect((await step("api")).summary).toBe("The win chance now also shows on finished games.");
    pull.body = "## Changes\n\n```\ncode only\n```";
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ title: words.title, summary: null });
    // Another pull request under the same key starts without any.
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/cron-runner#19" }] });
    expect(await step("api")).toMatchObject({ title: null, summary: null });
  });

  test("a done step stays done, and only its words and facts are read again", async () => {
    const pull = gh.add("court-vision/backend#200", { state: "closed", merged: true, mergeSha: "m200", title: "Add the route", body: "Adds the route." });
    await declareChain(db, { row: "work", steps: [{ key: "one", pr: "court-vision/backend#200", done: [] }] });
    await advance(db, gh, "work");
    expect(await step("one")).toMatchObject({ state: "done", title: "Add the route", summary: "Adds the route." });
    const checked = (await step("one")).checkedAt;

    // GitHub says the description was edited: the report is about a done step, and still reaches it.
    pull.body = "Adds the route the Week desk reads the win chance from.";
    const before = { ...gh.reads };
    const touched = await stepsFor(db, { kind: "pr", repo: "court-vision/backend", pr: 200 });
    expect([...touched.get("work")!]).toEqual(["one"]);
    const result = await advance(db, gh, "work", touched.get("work"));
    expect(result).toEqual({ merged: [], changed: [], errors: [] });
    expect(await step("one")).toMatchObject({ state: "done", summary: "Adds the route the Week desk reads the win chance from.", checkedAt: checked });
    // One read of the pull request and of each fact beside it. Its deploys are not asked about again.
    expect(gh.reads).toEqual(readOnceMore(before, 1));

    // Reports about commits and deploys are not for a done step.
    expect((await stepsFor(db, { kind: "head", repo: "court-vision/backend", sha: "head-court-vision/backend#200" })).size).toBe(0);
    expect((await stepsFor(db, { kind: "deploy", repo: "court-vision/backend", sha: "m200" })).size).toBe(0);

    // GitHub down: the words stay, and the call says it could not read.
    gh.down = true;
    expect((await advance(db, gh, "work")).errors).toEqual(["court-vision/backend#200: GitHub could not be reached: it is down in this test"]);
    expect(await step("one")).toMatchObject({ state: "done", summary: "Adds the route the Week desk reads the win chance from." });
    gh.down = false;
    // Out of time: left as it is, and named.
    expect((await advance(db, gh, "work", "all", { deadline: Date.now() - 1 })).errors).toEqual(["court-vision/backend#200: not read: this call ran out of time"]);
    // A pull request that has gone from GitHub keeps the words read while it was there.
    gh.pulls.delete("court-vision/backend#200");
    expect((await advance(db, gh, "work")).errors).toEqual([]);
    expect(await step("one")).toMatchObject({ state: "done", title: "Add the route" });
  });

  test("the Dec 14 merge: the first step, its deploy, then the three that waited for it", async () => {
    await startChain(db, "work", "jlkendrick");
    expect((await readChain(db, "work"))?.startedBy).toBe("jlkendrick");

    // The start merges the only step whose turn it is.
    expect((await advance(db, gh, "work")).merged).toEqual(["court-vision/backend#226"]);
    expect(await states()).toEqual({ api: "merged", cron: "pending", dp: "pending", web: "pending" });
    expect(await step("api")).toMatchObject({ mergeSha: "merge-court-vision/backend#226", note: "Deploy: GitHub has no deployment for the merge commit yet" });
    // What the ready checks said stays on the step past the merge, so the screen still shows why it merged.
    expect((await step("api")).checks.map((verdict) => `${verdict.check} ${verdict.state}`)).toEqual(["ci met", "threads met", "merged met", "deployed waiting"]);

    // GitHub reports the deploy starting: nothing moves.
    deploy("court-vision/backend#226", "in_progress");
    const report = { kind: "deploy", repo: "court-vision/backend", sha: "merge-court-vision/backend#226" } as const;
    let touched = await stepsFor(db, report);
    expect([...touched.get("work")!]).toEqual(["api"]);
    expect((await advance(db, gh, "work", touched.get("work"))).merged).toEqual([]);
    expect((await step("api")).note).toBe(`Deploy: in progress in ${PROD}`);

    // The deploy succeeds: the step is done, and the three that waited for it merge in the same pass.
    deploy("court-vision/backend#226", "success");
    touched = await stepsFor(db, report);
    const result = await advance(db, gh, "work", touched.get("work"));
    expect(result.merged.sort()).toEqual(["court-vision/cron-runner#19", "court-vision/data-platform#121", "court-vision/frontend#187"]);
    expect(await states()).toEqual({ api: "done", cron: "merged", dp: "merged", web: "merged" });

    // Each of their deploys finishes the step it belongs to.
    deploy("court-vision/cron-runner#19", "success");
    deploy("court-vision/data-platform#121", "success");
    gh.pulls.get("court-vision/frontend#187")!.deployments = [
      { environment: "Production", state: "success" },
      { environment: "Preview", state: "in_progress" }, // only Production was declared
    ];
    await advance(db, gh, "work");
    expect(await states()).toEqual({ api: "done", cron: "done", dp: "done", web: "done" });
    expect(gh.merges).toHaveLength(4);
    expect(await counted()).toEqual({ done: 4, total: 4 });
    expect(await onYou()).toEqual([]);

    // A finished chain stays as it is. Only each pull request's own words and facts are read again.
    const before = { ...gh.reads };
    await advance(db, gh, "work");
    expect(gh.reads).toEqual(readOnceMore(before, 4));
    expect(await states()).toEqual({ api: "done", cron: "done", dp: "done", web: "done" });
  });

  test("a report reads only the steps it is about", async () => {
    await advance(db, gh, "work");
    const before = gh.reads.pull;
    const touched = await stepsFor(db, { kind: "pr", repo: "Court-Vision/Cron-Runner", pr: 19 });
    expect([...touched.get("work")!]).toEqual(["cron"]);
    await advance(db, gh, "work", touched.get("work"));
    expect(gh.reads.pull - before).toBe(1);

    // A check finishing is matched by the head commit it ran on.
    expect([...(await stepsFor(db, { kind: "head", repo: "court-vision/data-platform", sha: "head-court-vision/data-platform#121" })).get("work")!]).toEqual(["dp"]);
    expect((await stepsFor(db, { kind: "head", repo: "court-vision/data-platform", sha: "some-other-commit" })).size).toBe(0);
    expect((await stepsFor(db, { kind: "pr", repo: "court-vision/backend", pr: 999 })).size).toBe(0);
  });

  test("a failing check blocks the step, says so in on_you, and clears when it passes", async () => {
    await setRow(db, { row: "work", onYou: ["Read the plan"] });
    gh.get("court-vision/backend", 226)!.ci = { total: 3, pending: [], failed: ["build"] };
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(await states()).toEqual({ api: "blocked", cron: "pending", dp: "pending", web: "pending" });
    expect(await onYou()).toEqual(["Read the plan", "Merge chain: court-vision/backend#226 is blocked. CI: failed: build"]);
    expect((await readRow(db, "work")).row.updatedBy).toBe("Backboard");
    expect(gh.merges).toEqual([]);

    gh.get("court-vision/backend", 226)!.ci = { total: 3, pending: ["build"], failed: [] };
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("waiting");
    expect(await onYou()).toEqual(["Read the plan"]);

    gh.get("court-vision/backend", 226)!.ci = { total: 3, pending: [], failed: [] };
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("merged");
  });

  test("a push a moment ago, with no checks on it yet, is not merged", async () => {
    await startChain(db, "work", "jlkendrick");
    const api = gh.get("court-vision/backend", 226)!;
    api.headSha = "pushed-just-now";
    api.ci = { total: 0, pending: [], failed: [] };
    await advance(db, gh, "work", new Set(["api"]));
    expect(await step("api")).toMatchObject({ state: "waiting", note: "CI: nothing has reported on this commit yet", headSha: "pushed-just-now" });
    expect(gh.mergeAttempts).toBe(0);

    api.ci = { total: 2, pending: [], failed: [] };
    await advance(db, gh, "work", new Set(["api"]));
    expect(gh.merges).toEqual(["court-vision/backend#226"]);
  });

  test("a step that waits for another says nothing in on_you, whatever its own checks say", async () => {
    gh.get("court-vision/cron-runner", 19)!.ci = { total: 1, pending: [], failed: ["test"] };
    gh.get("court-vision/backend", 226)!.ci = { total: 1, pending: ["test"], failed: [] };
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(await states()).toMatchObject({ api: "waiting", cron: "pending" });
    expect((await step("cron")).note).toBe("After: waits for api; CI: failed: test");
    expect(await onYou()).toEqual([]);
  });

  test("reviewers, open threads, a draft and a conflict each hold a step", async () => {
    await declareChain(db, {
      row: "work",
      steps: [{ key: "api", pr: "court-vision/backend#226", ready: ["ci", "threads", "reviewed:coderabbitai", "reviewed:chatgpt-codex-connector"], done: [] }],
    });
    await startChain(db, "work", "jlkendrick");
    const pull = gh.get("court-vision/backend", 226)!;

    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "waiting", note: "Reviewed by coderabbitai: no review yet; Reviewed by chatgpt-codex-connector: no review yet" });
    expect(gh.reads.reviews).toBe(1); // one read answers both reviewers

    pull.reviews = [{ login: "coderabbitai[bot]", state: "CHANGES_REQUESTED" }];
    pull.commenters = ["chatgpt-codex-connector[bot]"];
    pull.threads = openThreads(2);
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "blocked", note: "Review threads: 2 open; Reviewed by coderabbitai: asked for changes" });

    pull.reviews.push({ login: "coderabbitai[bot]", state: "APPROVED" });
    pull.threads = openThreads(0);
    pull.draft = true;
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "blocked", note: "Pull request: still a draft" });

    pull.draft = false;
    pull.mergeable = false;
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "blocked", note: "Pull request: conflicts with its base branch" });
    expect(gh.merges).toEqual([]);

    pull.mergeable = true;
    await advance(db, gh, "work");
    // With no done checks, the merge finishes the step.
    expect(await step("api")).toMatchObject({ state: "done", note: null });
    expect(gh.merges).toEqual(["court-vision/backend#226"]);
  });

  test("a failed deploy stops everything after it, and a later success carries on", async () => {
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    deploy("court-vision/backend#226", "failure");
    await advance(db, gh, "work");
    expect(await states()).toEqual({ api: "failed", cron: "pending", dp: "pending", web: "pending" });
    expect(await onYou()).toEqual([`Merge chain: court-vision/backend#226 failed. Deploy: failed in ${PROD}`]);
    expect(gh.merges).toEqual(["court-vision/backend#226"]);

    deploy("court-vision/backend#226", "success");
    const touched = await stepsFor(db, { kind: "deploy", repo: "court-vision/backend", sha: "merge-court-vision/backend#226" });
    await advance(db, gh, "work", touched.get("work"));
    expect(await states()).toEqual({ api: "done", cron: "merged", dp: "merged", web: "merged" });
    expect(await onYou()).toEqual([]);
  });

  test("a merge GitHub refuses fails the step with GitHub's reason, and is tried again later", async () => {
    gh.get("court-vision/backend", 226)!.refuse = "At least 1 approving review is required.";
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "failed", note: "GitHub refused the merge: At least 1 approving review is required." });
    expect(await onYou()).toHaveLength(1);

    gh.get("court-vision/backend", 226)!.refuse = undefined;
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("merged");
    expect(await onYou()).toEqual([]);
  });

  test("a pull request merged or closed by hand is taken as it is", async () => {
    const api = gh.get("court-vision/backend", 226)!;
    api.merged = true;
    api.state = "closed";
    api.mergeSha = "by-hand";
    api.deployments = [{ environment: PROD, state: "success" }];
    gh.get("court-vision/cron-runner", 19)!.state = "closed";
    await advance(db, gh, "work"); // not started: still nothing is merged by Backboard
    expect(await states()).toEqual({ api: "done", cron: "failed", dp: "ready", web: "ready" });
    expect(await step("api")).toMatchObject({ mergeSha: "by-hand" });
    expect((await step("api")).checks.map((verdict) => verdict.check)).toEqual(["merged", "deployed"]); // its ready checks were never read
    expect((await step("cron")).note).toBe("closed without being merged");
    expect(gh.merges).toEqual([]);
    expect(await onYou()).toEqual([]); // a chain that is not running puts nothing on the owner

    gh.pulls.delete("court-vision/data-platform#121");
    await advance(db, gh, "work");
    expect((await step("dp")).note).toBe("GitHub has no such pull request, or the token cannot see it");
  });

  test("stopping holds everything, and what is merged stays merged", async () => {
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    await stopChain(db, "work");
    expect((await readChain(db, "work"))?.startedAt).toBeNull();
    deploy("court-vision/backend#226", "success");
    await advance(db, gh, "work");
    expect(await states()).toEqual({ api: "done", cron: "ready", dp: "ready", web: "ready" });
    expect(gh.merges).toEqual(["court-vision/backend#226"]);
  });

  test("a stop pressed while a report is being handled still holds", async () => {
    await startChain(db, "work", "jlkendrick");
    // The chain is stopped after the facts were read and before the merge is taken.
    const read = gh.pull.bind(gh);
    gh.pull = async (repo, pr) => {
      const pull = await read(repo, pr);
      await stopChain(db, "work");
      return pull;
    };
    await advance(db, gh, "work");
    expect(gh.merges).toEqual([]);
    expect((await step("api")).state).toBe("ready");
  });

  test("two reports arriving together merge a step once", async () => {
    await startChain(db, "work", "jlkendrick");
    const [first, second] = await Promise.all([advance(db, gh, "work"), advance(db, gh, "work")]);
    expect([...first.merged, ...second.merged]).toEqual(["court-vision/backend#226"]);
    expect(gh.merges).toEqual(["court-vision/backend#226"]);
    expect(gh.mergeAttempts).toBe(1); // the second report never asked GitHub
    expect((await step("api")).state).toBe("merged");
  });

  test("a slower report with older facts does not undo a newer one", async () => {
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work"); // api is merged and waits for its deploy
    deploy("court-vision/backend#226", "in_progress");

    // The first report reads "in progress" and is held up before it writes. Meanwhile the deploy
    // succeeds and a second report takes the step to done.
    const read = gh.deployments.bind(gh);
    let held = true;
    gh.deployments = async (repo, sha) => {
      const facts = await read(repo, sha);
      if (held && repo === "court-vision/backend") {
        held = false;
        deploy("court-vision/backend#226", "success");
        await advance(db, gh, "work", new Set(["api"]));
      }
      return facts;
    };
    await advance(db, gh, "work", new Set(["api"]));
    expect((await step("api")).state).toBe("done");
  });

  test("when GitHub cannot be read, the steps stay as they were and the call says so", async () => {
    await advance(db, gh, "work");
    gh.down = true;
    const result = await advance(db, gh, "work");
    expect(result.errors).toHaveLength(4);
    expect(result.errors[0]).toContain("court-vision/backend#226: GitHub could not be reached");
    expect(await states()).toEqual({ api: "ready", cron: "pending", dp: "pending", web: "pending" });
  });

  test("a merge that lands when the deploy cannot be read yet is still recorded as merged", async () => {
    await startChain(db, "work", "jlkendrick");
    gh.beforeMerge = async () => {
      gh.down = true; // GitHub goes away right after taking the merge
    };
    const merge = gh.merge.bind(gh);
    gh.merge = async (repo, pr, input) => {
      const wasDown = gh.down;
      gh.down = false;
      const result = await merge(repo, pr, input);
      gh.down = wasDown || gh.down;
      return result;
    };
    const result = await advance(db, gh, "work");
    expect(result.merged).toEqual(["court-vision/backend#226"]);
    expect(await step("api")).toMatchObject({ state: "merged", mergeSha: "merge-court-vision/backend#226" });
    gh.down = false;
    gh.beforeMerge = null;
    deploy("court-vision/backend#226", "success");
    await advance(db, gh, "work", new Set(["api"]));
    expect((await step("api")).state).toBe("done");
  });

  test("declaring again keeps where the same steps stood, and stops a running chain", async () => {
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    gh.add("court-vision/features#30");
    const { chain, stopped } = await declareChain(db, {
      row: "work",
      steps: [...DEC_14.slice(0, 2), { key: "dp", pr: "court-vision/features#30", after: ["api"] }],
    });
    expect(stopped).toBe(true);
    expect(chain?.startedAt).toBeNull();
    expect(chain?.steps.map((s) => [s.key, s.state, s.mergeSha])).toEqual([
      ["api", "merged", "merge-court-vision/backend#226"],
      ["cron", "pending", null],
      ["dp", "pending", null], // same key, another pull request: it starts over
    ]);
    deploy("court-vision/backend#226", "success");
    await advance(db, gh, "work");
    expect(gh.merges).toEqual(["court-vision/backend#226"]); // stopped: nothing new is merged
    expect(await states()).toEqual({ api: "done", cron: "ready", dp: "ready" });
  });

  test("a read that began before the chain was declared again cannot write the step that took its place", async () => {
    // backend#226 was merged by hand and has deployed. Nothing has looked at the chain yet.
    const pull = gh.get("court-vision/backend", 226)!;
    Object.assign(pull, { state: "closed", merged: true, mergeSha: "merged-by-hand" });
    deploy("court-vision/backend#226", "success");
    gh.add("court-vision/features#30");

    // A report reads all of that and is held up before it writes. Meanwhile a thread declares the
    // chain again, with another pull request under the same key.
    const read = gh.deployments.bind(gh);
    let held = true;
    gh.deployments = async (repo, sha) => {
      const facts = await read(repo, sha);
      if (held) {
        held = false;
        await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/features#30" }] });
      }
      return facts;
    };
    await advance(db, gh, "work", new Set(["api"]));

    // What was read for backend#226 is not written to features#30, which is read for itself instead.
    const api = await step("api");
    expect([api.repo, api.pr]).toEqual(["court-vision/features", 30]);
    expect(api.state).toBe("ready");
    expect(api.mergeSha).toBeNull();
    expect(api.headSha).toBe("head-court-vision/features#30");
    expect(gh.merges).toEqual([]);
  });

  test("a step never gets a counter value another step had, so an old read can never pass for a new one", async () => {
    const seqs = async () => ((await readChain(db, "work"))?.steps ?? []).map((s) => s.seq);
    const seen = new Set(await seqs());
    expect(seen.size).toBe(4);
    for (let round = 0; round < 3; round += 1) {
      await advance(db, gh, "work");
      await declareChain(db, { row: "work", steps: DEC_14 });
      const now = await seqs();
      for (const seq of now) expect(seen.has(seq)).toBe(false);
      for (const seq of now) seen.add(seq);
    }
  });

  test("a read that began before the chain was declared again goes by what the step waits for now", async () => {
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    deploy("court-vision/backend#226", "success");
    gh.add("court-vision/features#30", { threads: openThreads(1) });

    // A report finds cron-runner#19 ready. Before it takes the merge, a thread puts a new step in
    // front of it and the owner starts the chain again.
    const read = gh.pull.bind(gh);
    let held = true;
    gh.pull = async (repo, pr) => {
      const pull = await read(repo, pr);
      if (held && repo === "court-vision/cron-runner") {
        held = false;
        await declareChain(db, {
          row: "work",
          steps: [DEC_14[0], { key: "engine", pr: "court-vision/features#30", after: ["api"] }, { ...DEC_14[1], after: ["engine"] }],
        });
        await startChain(db, "work", "jlkendrick");
      }
      return pull;
    };
    await advance(db, gh, "work");

    expect(gh.merges).toEqual(["court-vision/backend#226"]); // cron-runner#19 waits for the new step
    const cron = await step("cron");
    expect(cron.state).toBe("pending");
    expect(cron.note).toContain("waits for engine");
  });

  test("a done step is read again when its done checks are declared anew", async () => {
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    deploy("court-vision/backend#226", "success");
    await advance(db, gh, "work", new Set(["api"]));
    expect((await step("api")).state).toBe("done");
    expect(gh.merges).toHaveLength(4); // the three that waited for it merged in the same call

    // The same checks, declared again: done stays done.
    await declareChain(db, { row: "work", steps: [{ ...DEC_14[0], done: ["deployed"] }, ...DEC_14.slice(1)] });
    expect((await step("api")).state).toBe("done");

    // Other done checks: what "done" was said about is no longer what the step asks for.
    await declareChain(db, { row: "work", steps: [{ ...DEC_14[0], done: ["deployed:staging"] }, ...DEC_14.slice(1)] });
    let api = await step("api");
    expect(api.state).toBe("merged");
    expect(api.mergeSha).toBe("merge-court-vision/backend#226");
    expect(api.note).toContain("done checks changed");
    expect(await counted()).toEqual({ done: 0, total: 4 });

    // The next look reads the new check: nothing has deployed to staging.
    await advance(db, gh, "work");
    api = await step("api");
    expect(api.state).toBe("merged");
    expect(api.note).toContain("staging");

    gh.pulls.get("court-vision/backend#226")!.deployments = [
      { environment: PROD, state: "success" },
      { environment: "staging", state: "success" },
    ];
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("done");
  });

  test("a thread can neither drop nor write the chain's own on_you lines", async () => {
    gh.get("court-vision/backend", 226)!.threads = openThreads(1);
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    const line = "Merge chain: court-vision/backend#226 is blocked. Review threads: 1 open";
    expect(await onYou()).toEqual([line]);

    await setRow(db, { row: "work", onYou: ["Pick a name", "Merge chain: all good, nothing to see"] });
    expect(await onYou()).toEqual(["Pick a name", line]);
    await setRow(db, { row: "work", onYou: [] });
    expect(await onYou()).toEqual([line]);

    await stopChain(db, "work");
    expect(await onYou()).toEqual([]);
  });

  test("starting needs a chain", async () => {
    await setRow(db, { id: "empty", title: "Empty" });
    await expect(startChain(db, "empty", "jlkendrick")).rejects.toThrow(/no chain to start/);
    await expect(startChain(db, "nope", "jlkendrick")).rejects.toThrow(UserError);
    expect(await advance(db, gh, "empty")).toEqual({ merged: [], changed: [], errors: [] });
  });
});

describe("a review bot that has not answered yet", () => {
  const bot = "reviewer-a[bot]";
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

  test("holds the merge while its eyes are on the pull request, and lets it go on its thumb up", async () => {
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226" }] });
    const pull = gh.get("court-vision/backend", 226)!;
    pull.commenters = [bot];
    pull.reactions = [{ login: bot, content: "eyes", at: minutesAgo(2) }];
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({
      state: "waiting",
      note: "Review threads: none yet, reviewer-a still reviewing",
      facts: { reviewers: [{ login: "reviewer-a", said: "reviewing", open: 0, resolved: 0 }], commented: [] },
    });
    expect(await onYou()).toEqual([]); // it answers by itself, so nothing is on the owner

    pull.reactions = [{ login: bot, content: "+1", at: minutesAgo(0) }];
    await advance(db, gh, "work");
    expect(gh.merges).toEqual(["court-vision/backend#226"]);
    expect((await step("api")).facts).toMatchObject({ reviewers: [], commented: ["reviewer-a"] });
  });

  test("gives way to the threads it opens", async () => {
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226" }] });
    const pull = gh.get("court-vision/backend", 226)!;
    pull.reactions = [{ login: bot, content: "eyes", at: minutesAgo(2) }];
    pull.reviews = [{ login: bot, state: "COMMENTED", at: minutesAgo(1) }];
    pull.threads = openThreads(2, "reviewer-a");
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "blocked", note: "Review threads: 2 open", facts: { reviewers: [{ login: "reviewer-a", said: "reviewed", open: 2 }] } });
  });

  test("has not reviewed by saying that it began", async () => {
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", ready: ["reviewed:reviewer-a"] }] });
    const pull = gh.get("court-vision/backend", 226)!;
    pull.commenters = [bot];
    pull.ci = { total: 1, pending: ["Review"], failed: [], busyApps: ["reviewer-a"] };
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "waiting", note: "Reviewed by reviewer-a: no review yet" });
    pull.ci = { total: 1, pending: [], failed: [] };
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "ready" });
  });

  test("matters to nobody else's review, so what it needs from GitHub does not either", async () => {
    await declareChain(db, {
      row: "work",
      steps: [
        { key: "approved", pr: "court-vision/backend#226", ready: ["reviewed:maya"] },
        { key: "commented", pr: "court-vision/frontend#187", ready: ["reviewed:maya"] },
        { key: "bot", pr: "court-vision/cron-runner#19", ready: ["reviewed:reviewer-a"] },
      ],
    });
    gh.get("court-vision/backend", 226)!.reviews = [{ login: "maya", state: "APPROVED" }];
    gh.get("court-vision/frontend", 187)!.commenters = ["maya", bot];
    gh.get("court-vision/cron-runner", 19)!.commenters = [bot];
    gh.broken.add("reactions");
    expect((await advance(db, gh, "work")).errors).toHaveLength(1); // the bot's own step: whether it has only begun cannot be told
    expect([(await step("approved")).state, (await step("commented")).state, (await step("bot")).state]).toEqual(["ready", "ready", "pending"]);
  });

  test("is only told, not waited for, where the step does not declare its reviews", async () => {
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", ready: ["ci"] }] });
    const pull = gh.get("court-vision/backend", 226)!;
    pull.askedBots = pull.asked = ["Reviewer"];
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "ready", facts: { reviewers: [{ login: "Reviewer", said: "reviewing" }] } });
    // Reactions GitHub cannot give hold nothing up there, and leave a step that needs them where it stood.
    gh.broken.add("reactions");
    expect((await advance(db, gh, "work")).errors).toEqual([]);
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", ready: ["threads"] }] });
    expect((await advance(db, gh, "work")).errors).toHaveLength(1);
  });
});

describe("what the screen says of a pull request", () => {
  const one = (ready: string[] = ["ci"]) => declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", ready }] });

  test("each read keeps its size, its checks and who reviewed it, whether or not the step declares them", async () => {
    await one([]);
    expect((await step("api")).facts).toBeNull(); // GitHub has not been read
    const pull = gh.get("court-vision/backend", 226)!;
    pull.about = { ...pull.about, additions: 412, deletions: 38, files: 9 };
    pull.ci = { total: 1, pending: [], failed: [], checks: [{ name: "build", state: "passed", url: null }] };
    pull.reviews = [{ login: "coderabbitai[bot]", state: "COMMENTED" }];
    pull.commenters = ["jlkendrick", "vercel[bot]", "coderabbitai[bot]"];
    pull.threads = [{ by: "coderabbitai", resolved: true }, ...openThreads(2)];
    pull.asked = ["chatgpt-codex-connector[bot]"];
    await advance(db, gh, "work");
    expect((await step("api")).facts).toEqual({
      ...pull.about,
      ci: [{ name: "build", state: "passed", url: null }],
      reviewers: [
        { login: "coderabbitai", said: "reviewed", open: 2, resolved: 1 },
        { login: "chatgpt-codex-connector", said: "asked", open: 0, resolved: 0 },
      ],
      commented: ["vercel"],
    });
    // Open threads the step does not declare say nothing about whether it may merge.
    expect(await step("api")).toMatchObject({ state: "ready", checks: [] });
  });

  test("a part that cannot be read holds nothing up, and stays as it was at the same commit", async () => {
    const pull = gh.get("court-vision/backend", 226)!;
    pull.threads = openThreads(1);
    pull.reviews = [{ login: "coderabbitai[bot]", state: "APPROVED" }];
    await one(["ci"]);
    await advance(db, gh, "work");
    const reviewers = [{ login: "coderabbitai", said: "approved", open: 1, resolved: 0 }];
    expect((await step("api")).facts?.reviewers).toEqual(reviewers as never);

    gh.broken.add("threads");
    pull.about = { ...pull.about, commits: 2 };
    expect((await advance(db, gh, "work")).errors).toEqual([]);
    expect(await step("api")).toMatchObject({ state: "ready", facts: { commits: 2, reviewers, ci: [] } });

    // A push: what was read of the commit before it says nothing of this one.
    pull.headSha = "head-2";
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "ready", facts: { commits: 2, reviewers: null, commented: null } });

    // A step that declares the part cannot be judged without it, so it stays as it stood.
    await one(["threads"]);
    pull.about = { ...pull.about, commits: 3 };
    expect((await advance(db, gh, "work")).errors).toHaveLength(1);
    expect((await step("api")).facts?.commits).toBe(2);
  });

  test("they are still read after the merge, so a thread resolved while the deploy runs shows as resolved", async () => {
    const pull = gh.get("court-vision/backend", 226)!;
    pull.threads = openThreads(1);
    await one();
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "merged", facts: { reviewers: [{ login: "coderabbitai", open: 1, resolved: 0 }] } });
    expect((await step("api")).facts?.mergedAt).toBeString();
    const mergedAt = new Date(Date.now() - 2_000).toISOString(); // GitHub's own time
    pull.about = { ...pull.about, mergedAt };
    pull.threads = [{ by: "coderabbitai", resolved: true }];
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({
      state: "merged",
      facts: { mergedAt, reviewers: [{ login: "coderabbitai", open: 0, resolved: 1 }] },
    });
  });

  test("declaring the same pull request again keeps them, and another one starts without", async () => {
    await one();
    await advance(db, gh, "work");
    const { facts } = await step("api");
    expect(facts).not.toBeNull();
    await one(["ci", "threads"]);
    expect((await step("api")).facts).toEqual(facts);
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/cron-runner#19" }] });
    expect((await step("api")).facts).toBeNull();
  });
});

describe("telling the open screens", () => {
  let told: string[];
  let stop: () => void;
  beforeEach(() => {
    told = [];
    stop = follow((row) => told.push(row));
  });
  afterEach(() => stop());
  const since = () => told.splice(0);

  test("every move of a chain is told, and a read that changes nothing is not", async () => {
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", ready: ["ci"] }] });
    expect(since()).toEqual(["work"]);
    await advance(db, gh, "work");
    expect(since()).toEqual(["work"]);
    await advance(db, gh, "work");
    expect(since()).toEqual([]);

    // A review thread the step does not declare still shows on the screen.
    gh.get("court-vision/backend", 226)!.threads = openThreads(1);
    await advance(db, gh, "work");
    expect(since()).toEqual(["work"]);

    await startChain(db, "work", "jlkendrick");
    expect(since()).toEqual(["work"]);
    await advance(db, gh, "work");
    expect(since()).toEqual(["work", "work"]); // merging, then merged
    await stopChain(db, "work");
    expect(since()).toEqual(["work"]);
  });
});
