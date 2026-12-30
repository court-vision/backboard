import { beforeEach, describe, expect, test } from "bun:test";

import { advance, checkSteps, declareChain, prName, readChain, startChain, type StepInput } from "../chain";
import { chainStatus } from "../chain-status";
import { ciVerdict } from "../checks";
import type { Db } from "../db";
import { asJudged, judge, type Need, type Rerun, type Standing } from "../needs";
import { UserError } from "../user-error";
import { FakeGitHub, failedRun, red } from "./fake-github";
import { testDb } from "./pglite";
import { makeRow, onOwner } from "./rows";

const MINUTE = 60_000;
const at = (minutes: number) => new Date(Date.now() + minutes * MINUTE).toISOString();
const WHY = "It is compared with the registry, which knows this service only once that is merged.";

const REGISTRY: StepInput = { key: "registry", pr: "acme/registry#1", done: [] };
const API: StepInput = { key: "api", pr: "acme/api#2", after: ["registry"], done: [], needs: [{ check: "contract", step: "registry", why: WHY }] };
const WEB: StepInput = { key: "web", pr: "acme/web#3", after: ["api"], done: [] };

describe("declaring what a check needs", () => {
  const taken = (step: Partial<StepInput>, others: StepInput[] = [REGISTRY]) => {
    const steps = checkSteps([...others, { ...API, ...step }]);
    const last = steps.at(-1)!;
    return "needs" in last ? last.needs : [];
  };

  test("it is kept as said, on one line", () => {
    expect(taken({ needs: [{ check: " contract ", step: " Registry ", why: ` ${WHY}\n` }] })).toEqual([{ check: "contract", step: "registry", why: WHY }]);
    expect(taken({ needs: undefined })).toEqual([]);
    // The step may be further back in the chain than the one right before.
    expect(taken({ after: ["web"] }, [REGISTRY, { ...WEB, after: ["registry"] }])).toHaveLength(1);
  });

  test("one that could never hold is refused, in words", () => {
    const need = { check: "contract", step: "registry", why: WHY };
    const refused = (step: Partial<StepInput>, message: RegExp, others?: StepInput[]) => {
      expect(() => taken(step, others)).toThrow(UserError);
      expect(() => taken(step, others)).toThrow(message);
    };
    refused({ needs: [{ ...need, step: "nowhere" }] }, /no pull request of this chain with that key/);
    refused({ needs: [{ ...need, step: "api" }] }, /has to come after "api"/);
    refused({ after: [] }, /has to come after "registry"/);
    refused({ needs: [{ ...need, check: " " }] }, /names its check/);
    refused({ needs: [{ ...need, why: "" }] }, /has no why/);
    refused({ needs: [{ ...need, why: "x".repeat(301) }] }, /why of "contract" is 301 characters/);
    refused({ needs: [need, { ...need, check: "Contract" }] }, /says twice/);
    refused({ needs: Array.from({ length: 11 }, () => need) }, /at most 10/);
    refused({ ready: ["threads"] }, /"ci" is not in its ready/);
    // A wait is over by a time or an event, which no check of a pull request hangs on.
    const hold: StepInput = { key: "hold", wait: { why: "Later.", event: "the games are over" } };
    refused({ after: ["hold"], needs: [{ ...need, step: "hold" }] }, /no pull request of this chain with that key/, [hold]);
    expect(() => checkSteps([{ ...hold, needs: [need] }, { ...WEB, after: ["hold"] }])).toThrow(/a wait merges nothing/);
  });
});

describe("what a red check comes to", () => {
  const needs: Need[] = [{ check: "Contract", step: "registry", why: WHY }];
  const now = Date.parse("2026-12-27T12:00:00Z");
  const time = (clock: string) => `2026-12-27T${clock}:00Z`;
  const open = new Map<string, Standing>([["registry", { name: "registry#1", doneAt: null }]]);
  const done = new Map<string, Standing>([["registry", { name: "registry#1", doneAt: time("11:30") }]]);
  const old = failedRun("contract", 7, time("11:00"));
  const one = (run = old, steps = done, reruns: Rerun[] = []) => {
    const [judged] = judge({ needs, reruns }, "head", [run], steps, now);
    return [judged.as, judged.ask, judged.words];
  };
  const rerun = (id: number, clock: string, sha = "head"): Rerun => ({ check: "contract", sha, id, at: time(clock) });

  test("nothing, until the other step is done", () => {
    expect(one(old, open)).toEqual(["later", false, "contract waits for registry#1, and is run again then"]);
    expect(one({ ...old, again: "no" }, open)).toEqual(["later", false, "contract waits for registry#1, and someone has to run it again then"]);
  });

  test("a new run, once it is, if it is from before", () => {
    expect(one()).toEqual(["again", true, "contract is run again, now that registry#1 is done"]);
    // Asked a moment ago: GitHub has yet to show the new run.
    expect(one(old, done, [rerun(7, "11:58")])).toEqual(["again", false, "contract is run again, now that registry#1 is done"]);
    // GitHub took it and showed nothing for a long time, so it is asked once more, but not for ever.
    expect(one(old, done, [rerun(7, "11:40")])[1]).toBe(true);
    expect(one(old, done, [rerun(7, "11:31"), rerun(7, "11:37"), rerun(7, "11:43")])).toEqual(["red", false, "contract, though registry#1 is done"]);
    // What was run again on another commit says nothing about this one.
    expect(one(old, done, [rerun(7, "11:58", "older")])[1]).toBe(true);
    expect(one({ ...old, again: "busy" })).toEqual(["again", false, "contract is run again once the rest of its workflow has finished"]);
  });

  test("a failure, if it is from after", () => {
    expect(one(failedRun("contract", 8, time("11:31")), done, [rerun(7, "11:30")])).toEqual(["red", false, "contract, though registry#1 is done"]);
  });

  test("a failure the owner is told how to get past, where GitHub cannot run it again", () => {
    expect(one(failedRun("contract", 7, time("11:00"), "no"))[2]).toBe(
      "contract, from before registry#1 is done. Run it again where it runs: Backboard can do that only for GitHub Actions",
    );
    expect(one({ name: "contract", id: null, startedAt: null, again: "no" })[0]).toBe("red");
  });

  test("a check can need two steps, and waits for the ones that are left", () => {
    const two = [...needs, { check: "contract", step: "web", why: WHY }];
    const words = (web: string | null) => judge({ needs: two, reruns: [] }, "head", [old], new Map([...done, ["web", { name: "web#3", doneAt: web }]]), now)[0].words;
    expect(words(null)).toBe("contract waits for web#3, and is run again then");
    expect(words(time("11:45"))).toBe("contract is run again, now that registry#1 and web#3 are done");
  });

  test("two checks of one name are each judged for themselves, and shown so", () => {
    const [after, before] = [failedRun("contract", 8, time("11:31")), old];
    const ci = red(after, before);
    const judged = judge({ needs, reruns: [] }, "head", ci.failedRuns, done, now);
    expect(judged.map((judgment) => judgment.as)).toEqual(["red", "again"]);
    expect(asJudged(ci.checks, judged).map((check) => check.state)).toEqual(["passed", "failed", "running"]);
  });

  test("a name matches however it is spaced and written", () => {
    const [need] = checkSteps([REGISTRY, { ...API, needs: [{ check: "Contract  (api)", step: "registry", why: WHY }] }]).flatMap((one) => ("needs" in one ? one.needs : []));
    expect(judge({ needs: [need], reruns: [] }, "head", [failedRun("contract  (API)", 7, time("11:00"))], open, now)).toHaveLength(1);
  });

  test("a red check that no need names is a failure beside it, and says so alone", () => {
    const ci = { ...red(old, failedRun("tests", 9, time("11:00"))), busyApps: [] };
    const judged = judge({ needs, reruns: [] }, "head", ci.failedRuns, open, now);
    expect(ciVerdict(ci, judged)).toEqual({ check: "ci", label: "CI", state: "failed", note: "failed: tests" });
    expect(asJudged(ci.checks, judged).map((check) => check.state)).toEqual(["passed", "later", "failed"]);

    const only = { ...red(old), busyApps: [] };
    expect(ciVerdict(only, judged)).toEqual({ check: "ci", label: "CI", state: "waiting", note: "contract waits for registry#1, and is run again then", turn: true });
    // A check that is still running can fail yet, so that is not only a matter of its turn.
    expect(ciVerdict({ ...only, total: 3, pending: ["build"] }, judged)).toEqual({ check: "ci", label: "CI", state: "waiting", note: "1 of 3 still running: build. contract waits for registry#1, and is run again then" });
  });
});

describe("a chain with a check that needs another step", () => {
  let db: Db;
  let gh: FakeGitHub;
  const HEAD = "head-acme/api#2";

  beforeEach(async () => {
    db = await testDb();
    gh = new FakeGitHub();
    await makeRow(db, { id: "work", title: "Work" });
    gh.add("acme/registry#1");
    gh.add("acme/api#2", { ci: red(failedRun("contract", 7, at(-60))) });
    gh.add("acme/web#3");
  });

  const api = () => gh.pulls.get("acme/api#2")!;
  const step = async (key: string) => (await readChain(db, "work"))!.steps.find((one) => one.key === key)!;
  const status = async () => chainStatus((await readChain(db, "work"))!, prName);
  const onYou = () => onOwner(db, "work");
  const declare = async (steps: StepInput[] = [REGISTRY, API]) => {
    await declareChain(db, { row: "work", steps });
    await advance(db, gh, "work", "all");
  };

  test("is ready to merge while the check is red, and shows what it waits for in place of a failure", async () => {
    await declare();
    expect(await status()).toMatchObject({ state: "ready" });
    expect(await step("api")).toMatchObject({ state: "pending", facts: { ci: [{ name: "lint", state: "passed" }, { name: "contract", state: "later" }] } });
    expect((await step("api")).note).toContain("contract waits for registry#1, and is run again then");
    expect(gh.ranAgain).toEqual([]);
  });

  test("is not ready while another check of the same pull request is red", async () => {
    api().ci = red(failedRun("contract", 7, at(-60)), failedRun("tests", 8, at(-60)));
    await declare();
    expect((await status()).state).not.toBe("ready");
    expect((await step("api")).note).toContain("failed: tests");
  });

  test("runs the check again once the step is merged, and goes on when it passes", async () => {
    await declare([REGISTRY, API, WEB]);
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", "all");
    expect(gh.merges).toEqual(["acme/registry#1"]);
    expect(gh.ranAgain).toEqual(["acme/api:7"]);
    expect(await step("api")).toMatchObject({ state: "waiting", note: "CI: contract is run again, now that registry#1 is done", reruns: [{ check: "contract", sha: HEAD, id: 7 }] });
    expect(await onYou()).toEqual([]);

    // A report before GitHub shows the new run asks for nothing.
    await advance(db, gh, "work", new Set(["api"]));
    api().ci = { total: 2, pending: ["contract"], failed: [] };
    await advance(db, gh, "work", new Set(["api"]));
    expect(gh.ranAgain).toHaveLength(1);

    api().ci = { total: 2, pending: [], failed: [] };
    await advance(db, gh, "work", new Set(["api"]));
    expect(gh.merges).toEqual(["acme/registry#1", "acme/api#2", "acme/web#3"]);
  });

  test("stops at a check that is red again after that, like at any other", async () => {
    await declare();
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", "all");
    api().ci = red(failedRun("contract", 9, at(1)));
    await advance(db, gh, "work", new Set(["api"]));
    expect(await step("api")).toMatchObject({ state: "blocked", note: "CI: failed: contract, though registry#1 is done", facts: { ci: [{}, { name: "contract", state: "failed" }] } });
    expect(await onYou()).toEqual([expect.stringContaining("contract, though registry#1 is done")]);
    expect(gh.ranAgain).toHaveLength(1);

    // A new commit whose check began after the merge is judged for itself.
    Object.assign(api(), { headSha: "head-2", ci: red(failedRun("contract", 12, at(2))) });
    await advance(db, gh, "work", new Set(["api"]));
    expect(await step("api")).toMatchObject({ state: "blocked" });
    expect(gh.ranAgain).toHaveLength(1);
  });

  test("runs it again before anyone starts the chain, when the other step was merged by hand", async () => {
    await declare([REGISTRY, API, WEB]);
    const registry = gh.pulls.get("acme/registry#1")!;
    Object.assign(registry, { merged: true, state: "closed", mergeSha: "m1", about: { ...registry.about, mergedAt: at(-1) } });
    await advance(db, gh, "work", new Set(["registry"]));
    expect(gh.ranAgain).toEqual(["acme/api:7"]);
    expect(gh.merges).toEqual([]);
  });

  test("also when a step in between is not done yet", async () => {
    // web waits for lib, and its check for the registry only.
    gh.add("acme/lib#4", { draft: true });
    gh.pulls.get("acme/web#3")!.ci = red(failedRun("contract", 20, at(-60)));
    await declare([REGISTRY, { key: "lib", pr: "acme/lib#4", after: ["registry"], done: [] }, { ...API, key: "web", pr: "acme/web#3", after: ["lib"] }]);
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", new Set(["registry"]));
    expect(gh.merges).toEqual(["acme/registry#1"]);
    expect(gh.ranAgain).toEqual(["acme/web:20"]);
    expect(await step("web")).toMatchObject({ state: "pending" });
  });

  test("waits for the rest of the workflow, which GitHub wants finished first", async () => {
    api().ci = red(failedRun("contract", 7, at(-60), "busy"));
    await declare();
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", "all");
    expect(gh.ranAgain).toEqual([]);
    expect(await step("api")).toMatchObject({ state: "waiting" });
    api().ci = red(failedRun("contract", 7, at(-60)));
    await advance(db, gh, "work", new Set(["api"]));
    expect(gh.ranAgain).toEqual(["acme/api:7"]);
  });

  test("says why when GitHub will not run it again, and asks once more at the next report", async () => {
    gh.refuseRunAgain = "Resource not accessible by personal access token";
    await declare();
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", "all");
    expect(await step("api")).toMatchObject({
      state: "blocked",
      note: "CI: failed: contract, and GitHub would not run it again: Resource not accessible by personal access token",
      reruns: [],
    });
    gh.refuseRunAgain = null;
    await advance(db, gh, "work", new Set(["api"]));
    expect(gh.ranAgain).toEqual(["acme/api:7"]);
    expect(await step("api")).toMatchObject({ state: "waiting" });
  });

  test("says so too when another report comes in while GitHub makes up its mind", async () => {
    gh.refuseRunAgain = "Not now";
    gh.duringRunAgain = async () => {
      gh.duringRunAgain = null;
      await advance(db, gh, "work", new Set(["api"]));
    };
    await declare();
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", "all");
    expect(await step("api")).toMatchObject({ state: "blocked", reruns: [] });
    expect(await onYou()).toEqual([expect.stringContaining("GitHub would not run it again: Not now")]);
  });

  test("two reports arriving together have it run again once", async () => {
    await declare();
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", new Set(["registry"]));
    api().ci = red(failedRun("contract", 7, at(-60)));
    await Promise.all([1, 2, 3].map(() => advance(db, gh, "work", new Set(["api"]))));
    expect(gh.ranAgain).toEqual(["acme/api:7"]);
  });

  test("declared again, it remembers what was run again", async () => {
    await declare();
    await startChain(db, "work", "owner");
    await advance(db, gh, "work", "all");
    await declare();
    expect(gh.ranAgain).toHaveLength(1);
    expect((await step("api")).reruns).toHaveLength(1);
  });
});
