import { beforeEach, describe, expect, test } from "bun:test";

import { advance, checkSteps, declareChain, MAX_STEPS, prName, readChain, readChains, startChain, stopChain, type StepInput } from "../chain";
import { chainStatus } from "../chain-status";
import type { Db } from "../db";
import { chainGraph } from "../graph";
import { follow } from "../live";
import { parseQuery } from "../search";
import { search } from "../search-text";
import { UserError } from "../user-error";
import { everyStep, isWaitedFor, nextTime, openWays, untilWords, waitState, type WaitInput } from "../waits";
import { FakeGitHub } from "./fake-github";
import { testDb } from "./pglite";
import { makeRow } from "./rows";

let db: Db;
let gh: FakeGitHub;

const HOUR = 3_600_000;
const LATER = new Date(Date.now() + 24 * HOUR).toISOString();
const EARLIER = new Date(Date.now() - 24 * HOUR).toISOString();
const WHY = "The merge restarts the api, which has to stay up through the games.";

const API: StepInput = { key: "api", pr: "acme/api#1", done: [] };
const WEB: StepInput = { key: "web", pr: "acme/web#2", done: [] };
const wait = (input: WaitInput, after: string[] = [], key = "hold"): StepInput => ({ key, wait: { why: WHY, ...input }, after });

beforeEach(async () => {
  db = await testDb();
  gh = new FakeGitHub();
  for (const [id, title] of [["work", "Work"], ["other", "The other work"]]) await makeRow(db, { id, title });
  for (const name of ["acme/api#1", "acme/web#2", "acme/lib#3", "acme/lib#4"]) gh.add(name);
});

const declare = (steps: StepInput[], row = "work") => declareChain(db, { row, steps });
const chainOf = async (row = "work") => (await readChain(db, row))!;
const states = async (row = "work", now = Date.now()) => {
  const chain = await chainOf(row);
  return Object.fromEntries(everyStep(chain).map((step) => [step.key, "why" in step ? waitState(step, chain, now) : step.state]));
};
const status = async (now = Date.now()) => chainStatus(await chainOf(), prName, now);

describe("declaring a wait", () => {
  test("one that says nothing, or cannot be read, is refused in words", () => {
    const refused = (step: StepInput, rest: StepInput[] = [{ ...API, after: ["hold"] }]) => {
      try {
        checkSteps([step, ...rest]);
      } catch (error) {
        if (error instanceof UserError) return error.message;
      }
      return "taken";
    };
    expect(refused(wait({ from: LATER }))).toBe("taken");
    expect(refused(wait({ from: "2028-02-29T23:30:00-06:00" }))).toBe("taken");
    expect(refused(wait({}))).toMatch(/does not say until when/);
    expect(refused(wait({ from: LATER, why: "  " }))).toMatch(/has no why/);
    for (const from of ["tomorrow", "2026-12-26", "2026-12-26T09:00:00", "2026-13-40T09:00:00Z", "2026-02-30T09:00:00Z", "2027-02-29T09:00:00-06:00"]) expect(refused(wait({ from }))).toMatch(/is not a time with its zone/);
    expect(refused(wait({ from: LATER, happened: true }))).toMatch(/has happened and no event/);
    expect(refused(wait({ event: "x".repeat(121) }))).toMatch(/event is 121 characters/);
    expect(refused({ ...wait({ from: LATER }), key: undefined })).toMatch(/needs a key/);
    expect(refused({ ...wait({ from: LATER }), ready: ["ci"] })).toMatch(/a wait merges nothing/);
    expect(refused({ ...wait({ from: LATER }), pr: "acme/api#9" })).toMatch(/both pr and wait/);
    expect(refused({ key: "hold" })).toMatch(/neither pr nor wait/);
    expect(refused(wait({ from: LATER }), [API])).toMatch(/No step comes after the wait "hold"/);
    expect(refused(wait({ from: LATER }, ["api"]))).toMatch(/in a loop/);
  });

  test("it can only be for the chain of another row that is there", async () => {
    await expect(declare([wait({ chain: "work" }), { ...API, after: ["hold"] }])).rejects.toThrow(/for the chain it is in/);
    await expect(declare([wait({ chain: "nowhere" }), { ...API, after: ["hold"] }])).rejects.toThrow(/there is no such row/);
    expect(await readChain(db, "work")).toBeNull();
  });

  test("it keeps its place among the steps, and the steps after it keep what they wait for behind it", async () => {
    await declare([API, wait({ from: LATER }, ["api"]), { ...WEB, after: ["hold"] }]);
    const chain = await chainOf();
    expect(everyStep(chain).map((step) => step.key)).toEqual(["api", "hold", "web"]);
    expect(chain.steps[1]).toMatchObject({ key: "web", after: ["api"], waits: ["hold"] });
    expect(chain.waits).toEqual([
      { rowId: "work", key: "hold", position: 2, after: ["api"], why: WHY, from: LATER, chain: null, chainDoneAt: null, event: null, eventAt: null },
    ]);
    expect((await readChains(db)).get("work")).toEqual(chain);
  });

  test("drawn, it stands between the two, whichever is declared first", async () => {
    const [api, hold, web] = [API, wait({ from: LATER }, ["api"]), { ...WEB, after: ["hold"] }];
    for (const steps of [[api, hold, web], [web, hold, api], [web, api, hold]]) {
      await declare(steps);
      const graph = chainGraph(await chainOf());
      expect(graph).toMatchObject({ columns: 3, lanes: 1, passes: [] });
      expect(graph.links.map((link) => link.from)).toEqual(["api", "hold"]);
    }
  });

  test("a chain full of waits that all name each other is as quick as any", async () => {
    const keys = Array.from({ length: MAX_STEPS - 1 }, (_, index) => `w${index}`);
    const waits = (from: string) => keys.map((key, index) => wait({ from }, keys.slice(0, index), key));
    for (const [from, ways] of [[LATER, 0], [EARLIER, keys.length]] as const) {
      await declare([...waits(from), { ...API, after: keys }]);
      const chain = await chainOf();
      expect(chain.steps[0]).toMatchObject({ after: [], waits: keys });
      expect(isWaitedFor(chain.steps[0], chain, Date.now())).toBe(ways === 0);
      expect(openWays(chain, Date.now()).size).toBe(ways);
      expect(chainGraph(chain)).toMatchObject({ columns: MAX_STEPS, lanes: 1 });
    }
  });

  test("a chain that is declared again while it is read comes out as one of the two", async () => {
    const [before, after] = [[API, wait({ from: LATER }, ["api"]), { ...WEB, after: ["hold"] }], [WEB, wait({ from: LATER }, ["web"]), { ...API, after: ["hold"] }]];
    await declare(before);
    let reads = 0;
    const slow: Db = { ...db, query: async <T,>(text: string, params?: unknown[]) => {
      if (reads++ === 1) await declare(after);
      return db.query<T>(text, params);
    } };
    for (const read of [async () => await readChain(slow, "work"), async () => (await readChains(slow)).get("work")]) {
      reads = 0;
      await declare(before);
      expect(chainGraph((await read())!).links.map((link) => link.from)).toEqual(["api", "hold"]);
    }
  });

  test("declaring the chain without it takes it away", async () => {
    await declare([wait({ from: LATER }), { ...API, after: ["hold"] }]);
    await declare([API]);
    expect((await chainOf()).waits).toEqual([]);
    expect((await chainOf()).steps[0]).toMatchObject({ after: [], waits: [] });
  });
});

describe("a wait tells and does not hold", () => {
  test("the chain says to wait, and a start goes past it, in the order of the pull requests", async () => {
    await declare([wait({ from: LATER }), { ...API, after: ["hold"] }, wait({ event: "the table has filled" }, ["api"], "fill"), { ...WEB, after: ["fill"], done: ["deployed"] }]);
    await advance(db, gh, "work");
    expect(gh.merges).toEqual([]);
    expect(await status()).toMatchObject({ state: "wait", label: "Wait", done: 0, total: 2, why: [], waits: [{ key: "hold" }, { key: "fill" }] });
    expect(await states()).toEqual({ hold: "standing", api: "ready", fill: "standing", web: "pending" });
    const chain = await chainOf();
    expect(chain.steps.map((step) => isWaitedFor(step, chain, Date.now()))).toEqual([true, true]);

    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(gh.merges).toEqual(["acme/api#1", "acme/web#2"]);
    expect(await states()).toEqual({ hold: "skipped", api: "done", fill: "skipped", web: "merged" });
    expect(await status()).toMatchObject({ state: "running", waits: [] });
  });

  test("what is before a wait still holds what is after it", async () => {
    gh.get("acme/api", 1)!.ci = { total: 1, pending: [], failed: ["build"] };
    await declare([API, wait({ from: EARLIER }, ["api"]), { ...WEB, after: ["hold"] }]);
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect(gh.merges).toEqual([]);
    expect(await states()).toEqual({ api: "blocked", hold: "over", web: "pending" });
  });

  test("something that is in the way is said first, with the wait beside it", async () => {
    gh.get("acme/api", 1)!.ci = { total: 1, pending: [], failed: ["build"] };
    await declare([wait({ from: LATER }), { ...API, after: ["hold"] }]);
    await advance(db, gh, "work");
    expect(await status()).toMatchObject({ state: "blocked", waits: [{ key: "hold" }] });
  });

  test("it stands again when he stops the chain, until everything after it is merged", async () => {
    gh.get("acme/web", 2)!.ci = { total: 1, pending: ["build"], failed: [] };
    await declare([wait({ from: LATER }), { ...API, after: ["hold"] }, { ...WEB, after: ["hold"] }]);
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    await stopChain(db, "work");
    expect(await states()).toEqual({ hold: "standing", api: "done", web: "waiting" });
    gh.get("acme/web", 2)!.merged = true;
    await advance(db, gh, "work");
    expect(await states()).toEqual({ hold: "skipped", api: "done", web: "done" });
  });
});

describe("a wait is over", () => {
  test("when its time has come", async () => {
    await declare([wait({ from: LATER }), { ...API, after: ["hold"] }]);
    await advance(db, gh, "work");
    const at = Date.parse(LATER);
    expect(await status(at - 1)).toMatchObject({ state: "wait" });
    expect(await status(at)).toMatchObject({ state: "ready", waits: [] });
    expect(nextTime([await chainOf()], at - 1)).toBe(at);
    expect(nextTime([await chainOf()], at)).toBeNull();
  });

  test("when the other row's chain is done, and it stays over when that row gets another chain", async () => {
    await declare([wait({ chain: "other" }), { ...API, after: ["hold"] }]);
    expect((await chainOf()).waits[0]).toMatchObject({ chain: { rowId: "other", title: "The other work", done: 0, total: 0 }, chainDoneAt: null });
    await declare([{ key: "a", pr: "acme/lib#3", done: [] }, { key: "b", pr: "acme/lib#4", done: [], after: ["a"] }], "other");
    gh.get("acme/lib", 3)!.merged = true;
    await advance(db, gh, "other");
    expect((await chainOf()).waits[0]).toMatchObject({ chain: { done: 1, total: 2 }, chainDoneAt: null });
    expect(await states()).toMatchObject({ hold: "standing" });

    const told: string[] = [];
    const stop = follow((row) => told.push(row));
    gh.get("acme/lib", 4)!.merged = true;
    await advance(db, gh, "other");
    stop();
    expect(told).toEqual(["other", "work"]);
    expect(await states()).toMatchObject({ hold: "over" });

    await declare([{ key: "c", pr: "acme/web#2" }], "other");
    expect(await states()).toMatchObject({ hold: "over" });
    await declare([wait({ chain: "other" }), { ...API, after: ["hold"] }]);
    expect(await states()).toMatchObject({ hold: "over" });
    // Under another key it is another wait, for the chain that row has now.
    await declare([wait({ chain: "other" }, [], "again"), { ...API, after: ["again"] }]);
    expect(await states()).toMatchObject({ again: "standing" });
  });

  test("also when that row is given another chain at the moment this one is done", async () => {
    await declare([wait({ chain: "other" }), { ...API, after: ["hold"] }]);
    await declare([{ key: "a", pr: "acme/lib#3", done: [] }], "other");
    gh.get("acme/lib", 3)!.merged = true;
    const busy: Db = { ...db, tx: async (fn) => {
      const out = await db.tx(fn);
      if ((await chainOf("other")).steps.every((step) => step.state === "done")) await declare([{ key: "b", pr: "acme/lib#4" }], "other");
      return out;
    } };
    await advance(busy, gh, "other");
    expect(await states("other")).toEqual({ b: "pending" });
    expect(await states()).toMatchObject({ hold: "over" });
  });

  test("the way on from it is open once the way to it is", async () => {
    await declare([API, wait({ from: EARLIER }, ["api"]), { ...WEB, after: ["hold"] }]);
    expect([...openWays(await chainOf(), Date.now())]).toEqual([]);
    gh.get("acme/api", 1)!.merged = true;
    await advance(db, gh, "work");
    expect([...openWays(await chainOf(), Date.now())]).toEqual(["api", "hold"]);
  });

  test("at once, when the other chain was done before", async () => {
    gh.get("acme/lib", 3)!.merged = true;
    await declare([{ key: "a", pr: "acme/lib#3", done: [] }], "other");
    await advance(db, gh, "other");
    const { chain } = await declare([wait({ chain: "other" }), { ...API, after: ["hold"] }]);
    expect(chain!.waits[0].chainDoneAt).not.toBeNull();
  });

  test("when a thread says that it happened, which later declarations keep until one takes it back", async () => {
    const event = "the job has run one clean night";
    const chain = (input: WaitInput) => declare([wait({ event, ...input }), { ...API, after: ["hold"] }]);
    await chain({});
    expect(await states()).toMatchObject({ hold: "standing" });
    await chain({ happened: true });
    expect(await states()).toMatchObject({ hold: "over" });
    const said = (await chainOf()).waits[0].eventAt;
    await chain({ why: "Another reason." });
    expect((await chainOf()).waits[0]).toMatchObject({ why: "Another reason.", eventAt: said });
    await chain({ happened: false });
    expect(await states()).toMatchObject({ hold: "standing" });
    await chain({ happened: true });
    await chain({ event: "the job has run two clean nights" });
    expect(await states()).toMatchObject({ hold: "standing" });
  });

  test("only when each thing it is for is so, and it says the ones that are left", async () => {
    await declare([wait({ from: LATER, event: "the job has run one clean night" }), { ...API, after: ["hold"] }]);
    const [hold] = (await chainOf()).waits;
    expect(untilWords(hold, Date.now())).toBe(`${LATER}, and the job has run one clean night`);
    expect(untilWords(hold, Date.parse(LATER))).toBe("the job has run one clean night");
    expect(await states("work", Date.parse(LATER))).toMatchObject({ hold: "standing" });
    await declare([wait({ from: LATER, event: "the job has run one clean night", happened: true }), { ...API, after: ["hold"] }]);
    expect(await states()).toMatchObject({ hold: "standing" });
    expect(await states("work", Date.parse(LATER))).toMatchObject({ hold: "over" });
  });
});

test("a search finds the reason of a wait", async () => {
  await declare([wait({ event: "the zebra has slept" }), { ...API, after: ["hold"] }]);
  const [found] = await search(db, parseQuery("restarts zebra")!);
  expect(found).toMatchObject({ row: { id: "work" }, passages: [{ label: "Wait in the merge chain", place: { part: "wait", at: 0 } }] });
});
