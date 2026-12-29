import { beforeEach, describe, expect, spyOn, test } from "bun:test";

import { advance, declareChain, prName, readChain, startChain, watchSteps, type Unread } from "../chain";
import { behind, chainStatus } from "../chain-status";
import type { Db } from "../db";
import { readRow, setRow } from "../store";
import { ABOUT, failedRun, FakeGitHub, red } from "./fake-github";
import { testDb } from "./pglite";

// GitHub cannot be read when a report comes in, and nobody presses anything afterwards.

const API = "court-vision/backend#226";
const WEB = "court-vision/frontend#187";
const PROD = "court-vision / production";
const HOUR = 60 * 60_000;

let db: Db;
let gh: FakeGitHub;

beforeEach(async () => {
  db = await testDb();
  gh = new FakeGitHub();
  await setRow(db, { id: "work", title: "Work" });
  gh.add(API);
  gh.add(WEB);
  await declareChain(db, { row: "work", steps: [{ key: "api", pr: API }, { key: "web", pr: WEB, after: ["api"], done: [] }] });
  await advance(db, gh, "work");
  await startChain(db, "work", "jlkendrick");
});

const step = async (key: string) => (await readChain(db, "work"))!.steps.find((one) => one.key === key)!;
const onYou = async () => (await readRow(db, "work")).row.onYou;
const api = new Set(["api"]);
/** As if this much time had passed since GitHub was first asked in vain, and it is due to be asked again. */
const due = (sinceMs: number, limit = false) => {
  const unread: Unread = { since: new Date(Date.now() - sinceMs).toISOString(), again: new Date(Date.now() - 1).toISOString(), limit };
  return db.query(`update chain_steps set unread = $1::jsonb where key = 'api'`, [JSON.stringify(unread)]);
};
const until = async (so: () => Promise<boolean>) => {
  for (let tries = 0; tries < 100 && !(await so()); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
};
const minutesOff = (unread: Unread | null) => (Date.parse(unread!.again) - Date.now()) / 60_000;

describe("while GitHub's limit on requests is used up", () => {
  test("a step stays as it stands and is read again when GitHub said, and the chain goes on without a press", async () => {
    const opens = Date.now() + 200;
    gh.limitUntil = opens;
    expect((await advance(db, gh, "work", api)).errors).toEqual([`${API}: GitHub takes no more requests`]);
    const held = await step("api");
    expect(held).toMatchObject({ state: "ready", unread: { again: new Date(opens).toISOString(), limit: true } });
    expect(await onYou()).toEqual([]);
    expect(gh.merges).toEqual([]);

    gh.limitUntil = undefined;
    await until(async () => (await step("api")).state === "merged");
    expect(gh.merges).toEqual([API]);
    expect((await step("api")).unread).toBeNull();
  });

  test("the reports that come in until then write nothing and change nothing", async () => {
    gh.limitUntil = Date.now() + HOUR;
    await advance(db, gh, "work", api);
    const first = await step("api");
    for (let report = 0; report < 5; report += 1) await advance(db, gh, "work", api);
    expect(await step("api")).toEqual(first);
  });

  test("a merge GitHub refused for it has not failed: it is made when GitHub takes requests again", async () => {
    const merge = gh.merge.bind(gh);
    const refusing = spyOn(gh, "merge").mockImplementation(async (...input) => {
      gh.limitUntil = Date.now() + 200;
      return merge(...input);
    });
    await advance(db, gh, "work", api);
    expect(await step("api")).toMatchObject({ state: "ready", note: "every check passed", mergeSha: null, unread: { limit: true } });
    expect(await onYou()).toEqual([]);

    refusing.mockRestore();
    gh.limitUntil = undefined;
    await until(async () => (await step("api")).state === "merged");
    expect(gh.merges).toEqual([API]);
  });

  test("a deploy that is due is not called stuck, since GitHub says when it can be asked", async () => {
    await advance(db, gh, "work", api);
    await db.query(`update chain_steps set due_at = now() - interval '1 second' where key = 'api'`);
    gh.limitUntil = Date.now() + 200;
    await advance(db, gh, "work", api);
    expect(await step("api")).toMatchObject({ state: "merged", unread: { limit: true } });
    expect(await onYou()).toEqual([]);

    // The deploy finished in the meantime, and its report was lost.
    gh.get("court-vision/backend", 226)!.deployments = [{ environment: PROD, state: "success" }];
    gh.limitUntil = undefined;
    await until(async () => (await step("web")).state === "done");
    expect(gh.merges).toEqual([API, WEB]);
  });

  test("a check that could not be run again for it has not been refused", async () => {
    gh.add("court-vision/typestry#33", { state: "closed", merged: true, mergeSha: "m33", about: { ...ABOUT, mergedAt: "2026-12-27T20:00:00Z" } });
    gh.get("court-vision/backend", 226)!.ci = red(failedRun("contract", 7, "2026-12-27T19:00:00Z"));
    await declareChain(db, {
      row: "work",
      steps: [
        { key: "types", pr: "court-vision/typestry#33", done: [] },
        { key: "api", pr: API, after: ["types"], needs: [{ check: "contract", step: "types", why: "It learns of it there." }] },
      ],
    });
    await startChain(db, "work", "jlkendrick");
    const runAgain = gh.runAgain.bind(gh);
    const refusing = spyOn(gh, "runAgain").mockImplementation(async (...input) => {
      gh.limitUntil = Date.now() + 200;
      return runAgain(...input);
    });
    await advance(db, gh, "work");
    expect(await step("api")).toMatchObject({ unread: { limit: true }, reruns: [] });
    expect((await step("api")).state).not.toBe("blocked");
    refusing.mockRestore();
    gh.limitUntil = undefined;
    await until(async () => gh.ranAgain.length > 0);
    expect(gh.ranAgain).toEqual(["court-vision/backend:7"]);
  });
});

describe("while GitHub is away", () => {
  test("it is asked again after a minute, and then after it has been away for twice as long", async () => {
    gh.down = true;
    await advance(db, gh, "work", api);
    expect(minutesOff((await step("api")).unread)).toBeCloseTo(1, 1);
    for (const [away, wait] of [[60_000, 1], [2 * 60_000, 2], [8 * 60_000, 8], [5 * HOUR, 60]]) {
      await due(away);
      await advance(db, gh, "work", api);
      const { unread } = await step("api");
      expect(minutesOff(unread)).toBeCloseTo(wait, 1);
      expect(Date.now() - Date.parse(unread!.since)).toBeGreaterThanOrEqual(away);
    }
  });

  test("a limit it names no end of, or one that is over already, is waited out the same way", async () => {
    for (const no of [null, Date.now() - 1_000]) {
      gh.limitUntil = no;
      await due(4 * 60_000, true);
      await advance(db, gh, "work", api);
      expect(minutesOff((await step("api")).unread)).toBeCloseTo(4, 1);
    }
  });

  test("a process that has just started asks what the one before it was about to", async () => {
    gh.down = true;
    await advance(db, gh, "work", api);
    await due(60_000);
    gh.down = false;
    await watchSteps(db, gh);
    await until(async () => (await step("api")).state === "merged");
    expect(gh.merges).toEqual([API]);
  });

  test("what only somebody can mend is not asked again", async () => {
    gh.down = true;
    gh.passes = false; // a token that ran out
    await advance(db, gh, "work", api);
    expect((await step("api")).unread).toBeNull();
    // It ran out while the step was waiting to be read again.
    await due(60_000);
    const before = gh.asked;
    await watchSteps(db, gh);
    await until(async () => (await step("api")).unread === null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await step("api")).unread).toBeNull();
    expect(gh.asked).toBe(before + 1);
  });

  test("a merge that got no answer is looked at again: it may have landed", async () => {
    const merge = gh.merge.bind(gh);
    const losing = spyOn(gh, "merge").mockImplementation(async (...input) => {
      await merge(...input);
      gh.down = true;
      return merge(...input); // GitHub took the merge, and its answer is lost
    });
    await advance(db, gh, "work", api);
    expect(await step("api")).toMatchObject({ state: "failed", unread: { limit: false } });
    expect((await onYou())[0]).toStartWith(`Merge chain: ${API} failed.`);
    losing.mockRestore();
    gh.down = false;
    await due(60_000);
    await watchSteps(db, gh);
    await until(async () => (await step("api")).state === "merged");
    expect(gh.merges).toEqual([API]);
    expect(await onYou()).toEqual([]);
  });
});

describe("what is said of it", () => {
  test("since when the chain may be behind, and when the last step will have been read again", async () => {
    expect(behind((await readChain(db, "work"))!)).toBeNull();
    gh.limitUntil = Date.now() + HOUR;
    await advance(db, gh, "work");
    const chain = (await readChain(db, "work"))!;
    expect(behind(chain)).toMatchObject({ since: chain.steps[0].unread!.since, again: new Date(gh.limitUntil).toISOString(), limit: true });
    // It runs, as it did: nobody has to do anything.
    expect(chainStatus(chain, prName).state).toBe("running");
  });

  test("a chain that is declared again keeps what is owed, and a step that is done owes nothing", async () => {
    gh.limitUntil = Date.now() + HOUR;
    await advance(db, gh, "work");
    const { unread } = await step("web");
    await declareChain(db, { row: "work", steps: [{ key: "web", pr: WEB, done: [] }] });
    expect((await step("web")).unread).toEqual(unread);
    gh.limitUntil = undefined;
    gh.get("court-vision/frontend", 187)!.merged = true;
    await advance(db, gh, "work");
    expect(await step("web")).toMatchObject({ state: "done", unread: null });
  });
});
