import { describe, expect, test } from "bun:test";

import {
  CheckError,
  checkLabel,
  ciVerdict,
  deployedVerdict,
  normalizeChecks,
  parseCheck,
  reviewedVerdict,
  sameLogin,
  silentSince,
  threadsVerdict,
} from "../checks";

describe("declaring checks", () => {
  test("a check is a word, sometimes with an argument", () => {
    expect(parseCheck("ci")).toEqual({ name: "ci", arg: null });
    expect(parseCheck(" Reviewed : coderabbitai[bot] ")).toEqual({ name: "reviewed", arg: "coderabbitai[bot]" });
    expect(parseCheck("deployed:court-vision / production")).toEqual({ name: "deployed", arg: "court-vision / production" });
    expect(parseCheck("deployed:")).toEqual({ name: "deployed", arg: null });
  });

  test("a list is settled and loses its repeats", () => {
    expect(normalizeChecks("ready", ["CI", "threads", "ci", "reviewed:Someone", "reviewed:someone"])).toEqual([
      "ci",
      "threads",
      "reviewed:Someone",
    ]);
    expect(normalizeChecks("done", ["deployed", "deployed:Production"])).toEqual(["deployed", "deployed:Production"]);
    expect(normalizeChecks("ready", [])).toEqual([]);
  });

  test("a check on the wrong list, an unknown check or a wrong argument is refused in words", () => {
    expect(() => normalizeChecks("ready", ["deployed"])).toThrow(CheckError);
    expect(() => normalizeChecks("ready", ["deployed"])).toThrow(/is a done check/);
    expect(() => normalizeChecks("done", ["ci"])).toThrow(/is a ready check/);
    expect(() => normalizeChecks("ready", ["tests"])).toThrow(/ci, reviewed:<a GitHub login>, threads/);
    expect(() => normalizeChecks("ready", ["reviewed"])).toThrow(/needs a GitHub login/);
    expect(() => normalizeChecks("ready", ["ci:fast"])).toThrow(/takes nothing/);
  });

  test("a check has a name for the screen", () => {
    expect(checkLabel("ci")).toBe("CI");
    expect(checkLabel("threads")).toBe("Review threads");
    expect(checkLabel("reviewed:coderabbitai")).toBe("Reviewed by coderabbitai");
    expect(checkLabel("deployed")).toBe("Deploy");
    expect(checkLabel("deployed:Production")).toBe("Deploy to Production");
  });
});

describe("what a check says", () => {
  test("ci passes when nothing is running or failed", () => {
    expect(ciVerdict({ total: 3, pending: [], failed: [], checks: [], failedRuns: [], busyApps: [] })).toMatchObject({ state: "met", note: "3 checks passed" });
    expect(ciVerdict({ total: 1, pending: [], failed: [], checks: [], failedRuns: [], busyApps: [] }).note).toBe("1 check passed");
    // Nothing reported is not the same as passed: a push a moment ago has no checks yet.
    expect(ciVerdict({ total: 0, pending: [], failed: [], checks: [], failedRuns: [], busyApps: [] })).toMatchObject({ state: "waiting", note: "nothing has reported on this commit yet" });
    expect(ciVerdict({ total: 3, pending: ["build"], failed: [], checks: [], failedRuns: [], busyApps: [] })).toMatchObject({ state: "waiting", note: "1 of 3 still running: build" });
    expect(ciVerdict({ total: 3, pending: ["build"], failed: ["lint"], checks: [], failedRuns: [], busyApps: [] })).toMatchObject({ state: "failed", note: "failed: lint" });
    expect(ciVerdict({ total: 5, pending: [], failed: ["a", "b", "c", "d"], checks: [], failedRuns: [], busyApps: [] }).note).toBe("failed: a, b, c and 1 more");
  });

  test("a bot's login matches with or without its ending", () => {
    expect(sameLogin("coderabbitai", "coderabbitai[bot]")).toBe(true);
    expect(sameLogin("CodeRabbitAI[bot]", "coderabbitai")).toBe(true);
    expect(sameLogin("coderabbit", "coderabbitai")).toBe(false);
  });

  test("reviewed waits for a review or a comment, and stops on a request for changes", () => {
    const check = "reviewed:coderabbitai";
    expect(reviewedVerdict(check, "coderabbitai", [], [])).toMatchObject({ state: "waiting", note: "no review yet", check });
    expect(reviewedVerdict(check, "coderabbitai", [], ["coderabbitai[bot]"])).toMatchObject({ state: "met", note: "commented" });
    expect(reviewedVerdict(check, "coderabbitai", [{ login: "coderabbitai[bot]", state: "COMMENTED" }], [])).toMatchObject({ state: "met", note: "reviewed" });
    expect(reviewedVerdict(check, "coderabbitai", [{ login: "someone-else", state: "APPROVED" }], [])).toMatchObject({ state: "waiting" });
    expect(reviewedVerdict(check, "coderabbitai", [{ login: "coderabbitai[bot]", state: "CHANGES_REQUESTED" }], ["coderabbitai[bot]"])).toMatchObject({
      state: "failed",
      note: "asked for changes",
    });
  });

  test("the last review that took a side is the one that stands", () => {
    const reviews = [
      { login: "pat", state: "CHANGES_REQUESTED" },
      { login: "pat", state: "COMMENTED" },
    ];
    expect(reviewedVerdict("reviewed:pat", "pat", reviews, [])).toMatchObject({ state: "failed" });
    expect(reviewedVerdict("reviewed:pat", "pat", [...reviews, { login: "pat", state: "APPROVED" }], [])).toMatchObject({ state: "met", note: "approved" });
    expect(reviewedVerdict("reviewed:pat", "pat", [...reviews, { login: "pat", state: "DISMISSED" }], [])).toMatchObject({ state: "met", note: "reviewed" });
  });

  test("an open review thread blocks", () => {
    expect(threadsVerdict(0, [])).toMatchObject({ state: "met", note: "none open" });
    expect(threadsVerdict(2, [])).toMatchObject({ state: "failed", note: "2 open" });
    // With one open already, a bot still at work changes nothing about it.
    expect(threadsVerdict(2, ["reviewer-a"])).toMatchObject({ state: "failed", note: "2 open" });
  });

  test("no thread yet is not a pass while a review bot is at work", () => {
    expect(threadsVerdict(0, ["reviewer-a"])).toMatchObject({ state: "waiting", note: "none yet, reviewer-a still reviewing" });
    expect(threadsVerdict(0, ["reviewer-a", "reviewer-b"]).note).toBe("none yet, reviewer-a, reviewer-b still reviewing");
  });

  test("deployed waits for a deployment, then for it to finish", () => {
    const prod = "court-vision / production";
    expect(deployedVerdict("deployed", null, [])).toMatchObject({ state: "waiting" });
    expect(deployedVerdict("deployed", null, [{ environment: prod, state: "in_progress" }])).toMatchObject({ state: "waiting", note: `in progress in ${prod}` });
    expect(deployedVerdict("deployed", null, [{ environment: prod, state: "success" }])).toMatchObject({ state: "met", note: `live in ${prod}` });
    expect(deployedVerdict("deployed", null, [{ environment: prod, state: "inactive" }])).toMatchObject({ state: "met" });
    expect(deployedVerdict("deployed", null, [{ environment: prod, state: "failure" }])).toMatchObject({ state: "failed", note: `failed in ${prod}` });
    expect(deployedVerdict("deployed", null, [{ environment: prod, state: "error" }])).toMatchObject({ state: "failed" });
  });

  test("every deployment has to succeed, unless one environment is named", () => {
    const both = [
      { environment: "Production", state: "success" },
      { environment: "Preview", state: "in_progress" },
    ];
    expect(deployedVerdict("deployed", null, both)).toMatchObject({ state: "waiting", note: "in progress in Preview" });
    expect(deployedVerdict("deployed:production", "production", both)).toMatchObject({ state: "met", label: "Deploy to production" });
    expect(deployedVerdict("deployed:staging", "staging", both)).toMatchObject({ state: "waiting" });
  });

  test("a deploy is silent since the last word on it, or since the merge when there is none", () => {
    const merged = "2026-12-14T07:03:00Z";
    expect(silentSince(null, [], merged)).toBe(merged);
    const queued = { environment: "Production", state: "pending", at: "2026-12-14T07:04:00Z" };
    expect(silentSince(null, [queued], merged)).toBe(queued.at);
    const building = { ...queued, state: "in_progress", saidAt: "2026-12-14T07:06:00Z" };
    expect(silentSince(null, [building], merged)).toBe(building.saidAt);
    // One that finished says nothing about the one that has not, and of two still going the quieter one counts.
    const live = { environment: "Docs", state: "success", saidAt: "2026-12-14T07:09:00Z" };
    const slow = { environment: "Preview", state: "in_progress", saidAt: "2026-12-14T07:08:00Z" };
    expect(silentSince(null, [building, live, slow], merged)).toBe(building.saidAt);
    expect(silentSince("preview", [building, live, slow], merged)).toBe(slow.saidAt);
  });

  test("a redeploy to the same environment replaces the deployment before it", () => {
    const failedThenLive = [
      { environment: "Production", state: "failure", at: "2026-12-14T07:03:40Z" },
      { environment: "production", state: "success", at: "2026-12-14T07:09:10Z" },
    ];
    expect(deployedVerdict("deployed", null, failedThenLive)).toMatchObject({ state: "met", note: "live in production" });
    expect(deployedVerdict("deployed", null, [...failedThenLive].reverse())).toMatchObject({ state: "met" });
    // Live, then a later one that failed: the failure is what stands.
    const liveThenFailed = [
      { environment: "Production", state: "success", at: "2026-12-14T07:03:40Z" },
      { environment: "Production", state: "failure", at: "2026-12-14T07:09:10Z" },
    ];
    expect(deployedVerdict("deployed", null, liveThenFailed)).toMatchObject({ state: "failed" });
    // Without times, GitHub's own order is trusted: newest first.
    expect(deployedVerdict("deployed", null, [{ environment: "Production", state: "success" }, { environment: "Production", state: "failure" }])).toMatchObject({ state: "met" });
    // Another environment that failed still counts, unless one environment is named.
    const mixed = [...failedThenLive, { environment: "app-map", state: "failure", at: "2026-12-14T07:04:00Z" }];
    expect(deployedVerdict("deployed", null, mixed)).toMatchObject({ state: "failed", note: "failed in app-map" });
    expect(deployedVerdict("deployed:Production", "Production", mixed)).toMatchObject({ state: "met" });
  });
});
