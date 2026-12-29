import { describe, expect, test } from "bun:test";

import type { Chain, Step } from "../chain";
import { chainStatus, stepLook, waitsFor } from "../chain-status";
import type { Verdict } from "../checks";

const verdict = (check: string, state: Verdict["state"], note: string, label = check): Verdict => ({ check, label, state, note });
const step = (key: string, input: Partial<Step> = {}): Step => ({
  rowId: "work",
  key,
  position: 0,
  repo: "court-vision/backend",
  pr: 1,
  after: [],
  waits: [],
  ready: [],
  needs: [],
  reruns: [],
  reviews: null,
  done: [],
  method: "merge",
  plan: null,
  title: null,
  summary: null,
  state: "pending",
  note: null,
  checks: [],
  facts: null,
  headSha: null,
  mergeSha: null,
  unread: null,
  checkedAt: "2026-12-22T04:00:00Z",
  dueAt: null,
  seq: 1,
  ...input,
});
const chain = (steps: Step[], started = false): Chain => ({
  rowId: "work",
  startedAt: started ? "2026-12-22T05:00:00Z" : null,
  startedBy: started ? "jlkendrick" : null,
  waivedAt: null,
  steps,
  waits: [],
});
const of = (steps: Step[], started = false) => chainStatus(chain(steps, started), (one) => one.key);

const waits = verdict("after", "waiting", "waits for api", "After");
const green = verdict("ci", "met", "3 checks passed", "CI");

describe("where a chain stands before it is started", () => {
  test("ready only when every step would go through, the ones waiting their turn too", () => {
    const api = step("api", { state: "ready", checks: [green] });
    expect(of([api, step("web", { checks: [waits, green] })])).toEqual({ state: "ready", label: "Ready to merge", why: [], waits: [], done: 0, total: 2 });
    expect(of([api, step("web", { checks: [waits, verdict("ci", "waiting", "1 of 3 still running: build", "CI")] })])).toMatchObject({
      state: "checking",
      why: ["web: CI: 1 of 3 still running: build"],
    });
    expect(of([api, step("web", { checks: [waits, verdict("threads", "failed", "2 open", "Review threads")] })])).toMatchObject({
      state: "blocked",
      why: ["web: Review threads: 2 open"],
    });
  });

  test("says it waits for reviews when that is all it waits for", () => {
    const reviewing = verdict("threads", "waiting", "none yet, reviewer-a still reviewing", "Review threads");
    const building = verdict("ci", "waiting", "1 of 3 still running: build", "CI");
    const api = step("api", { state: "waiting", checks: [green, reviewing] });
    expect(of([api])).toEqual({
      state: "checking",
      label: "Waiting for reviews",
      why: ["api: Review threads: none yet, reviewer-a still reviewing"],
      waits: [],
      done: 0,
      total: 1,
    });
    expect(waitsFor(api)).toBe("Waiting for reviews");
    expect(stepLook(api)).toMatchObject({ look: "checking", word: "In review" });
    expect(of([api, step("web", { checks: [waits, building] })]).label).toBe("Waiting on checks");
    const both = step("api", { state: "waiting", checks: [building, reviewing] });
    expect(waitsFor(both)).toBe("Waiting on its checks");
    expect(stepLook(both)).toMatchObject({ word: "Checks running" });
  });

  test("not read yet until GitHub has been read for every step", () => {
    expect(of([step("api", { state: "ready" }), step("web", { checkedAt: null })])).toMatchObject({ state: "unread", why: [] });
  });

  test("a step that failed on its own says its note, and a merged one still counts as done", () => {
    expect(of([step("api", { state: "done" }), step("web", { state: "failed", note: "closed without being merged" })])).toEqual({
      state: "blocked",
      label: "Blocked",
      why: ["web: closed without being merged"],
      waits: [],
      done: 1,
      total: 2,
    });
  });
});

describe("where a started chain stands", () => {
  test("it says what it is doing, and nothing of a step whose turn has not come", () => {
    const steps = [
      step("core", { state: "done" }),
      step("api", { state: "merged", note: "Deploy: in progress" }),
      step("dp", { state: "waiting", note: "CI: 1 of 3 still running: build" }),
      step("web", { checks: [waits, verdict("ci", "failed", "failed: build", "CI")] }),
    ];
    expect(of(steps, true)).toEqual({
      state: "running",
      label: "Running",
      why: ["api: merged. Deploy: in progress", "dp: CI: 1 of 3 still running: build"],
      waits: [],
      done: 1,
      total: 4,
    });
  });

  test("blocked as soon as one step needs someone, and done once every step is", () => {
    expect(of([step("api", { state: "failed", note: "Deploy: failed in Production", mergeSha: "m" }), step("web")], true)).toMatchObject({
      state: "blocked",
      why: ["api: Deploy: failed in Production"],
    });
    expect(of([step("api", { state: "done" })], true)).toEqual({ state: "done", label: "Done", why: [], waits: [], done: 1, total: 1 });
    // A chain whose pull requests were all merged by hand is done without a start.
    expect(of([step("api", { state: "done" })])).toMatchObject({ state: "done" });
  });
});

describe("how one step is drawn", () => {
  test("a merge is half of a step, and a failed deploy keeps that half", () => {
    expect(stepLook(step("a", { state: "merged" }))).toEqual({ look: "live", word: "Deploying", filled: 0.5 });
    expect(stepLook(step("a", { state: "done" })).filled).toBe(1);
    expect(stepLook(step("a", { state: "failed", mergeSha: "m" }))).toEqual({ look: "bad", word: "Failed", filled: 0.5 });
    expect(stepLook(step("a", { state: "failed" })).filled).toBe(0);
  });

  test("a step waiting for its turn already shows whether it would be held up", () => {
    expect(stepLook(step("a", { checks: [waits, green] }))).toMatchObject({ look: "idle", word: "Waits its turn" });
    expect(stepLook(step("a", { checks: [waits, verdict("ci", "failed", "failed: build")] }))).toMatchObject({ look: "bad", word: "Blocked" });
    expect(stepLook(step("a", { checks: [waits, verdict("ci", "waiting", "still running")] }))).toMatchObject({ look: "checking" });
    // A check that waits for the step before it, too, holds nothing up once that one is done.
    expect(stepLook(step("a", { checks: [waits, { ...verdict("ci", "waiting", "contract waits for registry#1, and is run again then"), turn: true }] }))).toMatchObject({ look: "idle", word: "Waits its turn" });
    expect(stepLook(step("a", { checkedAt: null }))).toMatchObject({ look: "idle", word: "Not read yet" });
  });
});
