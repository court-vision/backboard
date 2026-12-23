import { beforeEach, describe, expect, test } from "bun:test";

import { advance, declareChain, deployMinutes, prName, readChain, startChain, stepsFor, stopChain, watchDeploys } from "../chain";
import { chainStatus } from "../chain-status";
import type { Db } from "../db";
import { readRow, setRow } from "../store";
import { ABOUT, FakeGitHub } from "./fake-github";
import { testDb } from "./pglite";

const PROD = "court-vision / production";
const API = "court-vision/backend#226";
const LINE = "Merge chain: court-vision/backend#226 is merged, but its deploy looks stuck.";

let db: Db;
let gh: FakeGitHub;

beforeEach(async () => {
  db = await testDb();
  gh = new FakeGitHub();
  await setRow(db, { id: "work", title: "Work", onYou: ["Look at the design"] });
  gh.add(API);
  gh.add("court-vision/frontend#187");
  await declareChain(db, {
    row: "work",
    steps: [
      { key: "api", pr: API },
      { key: "web", pr: "court-vision/frontend#187", after: ["api"], done: [] },
    ],
  });
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const chain = async () => (await readChain(db, "work"))!;
const step = async (key: string) => (await chain()).steps.find((one) => one.key === key)!;
const onYou = async () => (await readRow(db, "work")).row.onYou;
/** The merge, as GitHub tells of it, was this long ago. */
const mergedAgo = (minutes: number) => {
  gh.pulls.get(API)!.about = { ...ABOUT, mergedAt: ago(minutes) };
};
const deploy = (state: string, minutes: number) => {
  gh.pulls.get(API)!.deployments = [{ environment: PROD, state, at: ago(minutes), saidAt: ago(minutes) }];
};
/** Starts the chain, which merges the first step and waits for its deploy. */
const start = async () => {
  await startChain(db, "work", "jlkendrick");
  await advance(db, gh, "work");
};
/** The time for the deploy is up, and the process that would have looked is gone. */
const overdue = () => db.query(`update chain_steps set due_at = now() - interval '1 second' where key = 'api'`);
/** Waits until a timer has moved the step from "merged". */
const moved = async () => {
  for (let tries = 0; tries < 100 && (await step("api")).state === "merged"; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise((resolve) => setTimeout(resolve, 50));
};

describe("a deploy that goes silent", () => {
  test("a merged step gets a time, counted from the merge and then from the last word on its deploy", async () => {
    await start();
    const fromMerge = Date.parse((await step("api")).dueAt!) - Date.now();
    expect(fromMerge).toBeGreaterThan(14 * 60_000);
    expect(fromMerge).toBeLessThanOrEqual(15 * 60_000);

    // Merged long ago, and the deploy began a minute ago (a redeploy, say): that is not silence.
    mergedAgo(60);
    deploy("in_progress", 1);
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("merged");
    const fromDeploy = Date.parse((await step("api")).dueAt!) - Date.now();
    expect(fromDeploy).toBeGreaterThan(13 * 60_000);
    expect(fromDeploy).toBeLessThanOrEqual(14 * 60_000);

    deploy("success", 0);
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ state: "done", dueAt: null });
  });

  test("past its time the step is stuck and on the owner, and a late report carries the chain on", async () => {
    await start();
    mergedAgo(20);
    deploy("in_progress", 16);
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({
      state: "stuck",
      note: `Deploy: in progress in ${PROD}, and nothing new has come in for 15 minutes`,
      dueAt: null,
    });
    expect((await step("web")).state).toBe("pending");
    expect(chainStatus(await chain(), prName)).toMatchObject({ state: "blocked", done: 0 });
    const lines = await onYou();
    expect(lines[0]).toBe("Look at the design");
    expect(lines[1]).toStartWith(LINE);
    expect(lines).toHaveLength(2);

    // The report comes after all. It still finds the step.
    deploy("success", 0);
    const rows = await stepsFor(db, { kind: "deploy", repo: "court-vision/backend", sha: (await step("api")).mergeSha! });
    for (const [row, keys] of rows) await advance(db, gh, row, keys);
    expect((await step("api")).state).toBe("done");
    expect((await step("web")).state).toBe("done");
    expect(await onYou()).toEqual(["Look at the design"]);
  });

  test("a merge no deployment was ever recorded for is stuck too", async () => {
    await start();
    mergedAgo(20);
    await advance(db, gh, "work");
    expect((await step("api")).note).toBe("Deploy: GitHub has no deployment for the merge commit yet, and nothing new has come in for 15 minutes");
  });

  test("a report that never arrived is made up for when the time comes, also by a process that has just started", async () => {
    await start();
    await overdue();
    deploy("success", 5);
    await watchDeploys(db, gh);
    await moved();
    expect((await step("api")).state).toBe("done");
    expect(gh.merges).toEqual([API, "court-vision/frontend#187"]);
  });

  test("when the time comes GitHub is asked once, and not again", async () => {
    await start();
    mergedAgo(20);
    await overdue();
    const before = gh.reads.deployments;
    await watchDeploys(db, gh);
    await moved();
    expect((await step("api")).state).toBe("stuck");
    await watchDeploys(db, gh);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gh.reads.deployments).toBe(before + 1);
  });

  test("when GitHub cannot be read at that moment, the owner hears that too", async () => {
    await start();
    await overdue();
    gh.down = true;
    await watchDeploys(db, gh);
    await moved();
    expect((await step("api")).state).toBe("stuck");
    expect((await onYou())[1]).toContain("GitHub could not be read");
    // Before the time is up, a failed read still leaves the step as it was.
    gh.down = false;
    deploy("in_progress", 0);
    await advance(db, gh, "work");
    gh.down = true;
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("merged");
  });

  test("a deploy that finished or was given more time is not asked about", async () => {
    await start();
    await overdue();
    const before = { ...gh.reads };
    await watchDeploys(db, gh);
    await db.query(`update chain_steps set due_at = now() + interval '10 minutes' where key = 'api'`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(gh.reads).toEqual(before);
    expect((await step("api")).state).toBe("merged");
  });

  test("a stopped chain takes its line back, and a stuck step is not merged again", async () => {
    await start();
    mergedAgo(20);
    await advance(db, gh, "work");
    await stopChain(db, "work");
    expect(await onYou()).toEqual(["Look at the design"]);
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect((await onYou())[1]).toStartWith(LINE);
    expect(gh.merges).toEqual([API]);
  });

  test("declared again without a deploy check, a stuck step is done", async () => {
    await start();
    mergedAgo(20);
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("stuck");
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: API, done: [] }] });
    await advance(db, gh, "work");
    expect((await step("api")).state).toBe("done");
    expect(await onYou()).toEqual(["Look at the design"]);
  });

  test("the host can say how long a deploy may be silent", () => {
    expect(deployMinutes({})).toBe(15);
    expect(deployMinutes({ BACKBOARD_DEPLOY_MINUTES: "45" })).toBe(45);
    for (const wrong of ["", "soon", "0", "-5"]) expect(deployMinutes({ BACKBOARD_DEPLOY_MINUTES: wrong })).toBe(15);
  });
});
