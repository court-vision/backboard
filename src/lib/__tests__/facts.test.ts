import { describe, expect, test } from "bun:test";

import { onlyCommented, reviewersOf, reviewingBots } from "../facts";

const review = (login: string, state: string) => ({ login, state });
const thread = (by: string | null, resolved: boolean) => ({ by, resolved });

describe("who reviewed a pull request", () => {
  test("each reviewer, with the last side they took and their own threads", () => {
    expect(
      reviewersOf({
        author: "jlkendrick",
        asked: ["someone-else"],
        reviewing: [],
        reviews: [
          review("coderabbitai[bot]", "CHANGES_REQUESTED"),
          review("chatgpt-codex-connector[bot]", "COMMENTED"),
          review("coderabbitai[bot]", "APPROVED"),
          review("coderabbitai[bot]", "COMMENTED"), // takes no side, so the approval stands
        ],
        threads: [thread("coderabbitai", true), thread("coderabbitai", false), thread("CodeRabbitAI", true), thread("chatgpt-codex-connector", true)],
      }),
    ).toEqual([
      { login: "coderabbitai", said: "approved", open: 1, resolved: 2 },
      { login: "chatgpt-codex-connector", said: "reviewed", open: 0, resolved: 1 },
      { login: "someone-else", said: "asked", open: 0, resolved: 0 },
    ]);
  });

  test("the author's answers in threads are not a review, and a thread of their own is", () => {
    const base = { author: "jlkendrick", asked: [], reviewing: [], reviews: [review("jlkendrick", "COMMENTED")] };
    expect(reviewersOf({ ...base, threads: [] })).toEqual([]);
    expect(reviewersOf({ ...base, threads: [thread("jlkendrick", false)] })).toEqual([{ login: "jlkendrick", said: "reviewed", open: 1, resolved: 0 }]);
  });

  test("a reviewer asked again keeps what they said, and a deleted account's thread is nobody's", () => {
    expect(
      reviewersOf({ author: null, asked: ["coderabbitai"], reviewing: [], reviews: [review("coderabbitai[bot]", "DISMISSED")], threads: [thread(null, false)] }),
    ).toEqual([{ login: "coderabbitai", said: "dismissed", open: 0, resolved: 0 }]);
  });

  test("who only commented leaves out the author and every reviewer, and keeps one who was asked and only commented", () => {
    const reviewers = reviewersOf({ author: "jlkendrick", asked: ["greptile-apps[bot]"], reviewing: [], reviews: [review("coderabbitai[bot]", "COMMENTED")], threads: [] });
    expect(onlyCommented("jlkendrick", ["jlkendrick", "coderabbitai[bot]", "vercel[bot]", "greptile-apps[bot]"], reviewers)).toEqual(["vercel", "greptile-apps"]);
  });

  test("a bot at work is listed as reviewing, with its earlier threads, and a side it took stands", () => {
    expect(
      reviewersOf({
        author: "jlkendrick",
        asked: ["reviewer-c"],
        reviewing: ["reviewer-a", "reviewer-b", "reviewer-c"],
        reviews: [review("reviewer-a[bot]", "COMMENTED"), review("reviewer-b[bot]", "CHANGES_REQUESTED")],
        threads: [thread("reviewer-a", true)],
      }),
    ).toEqual([
      { login: "reviewer-a", said: "reviewing", open: 0, resolved: 1 },
      { login: "reviewer-b", said: "changes", open: 0, resolved: 0 },
      { login: "reviewer-c", said: "reviewing", open: 0, resolved: 0 },
    ]);
  });
});

describe("the review bots still at work", () => {
  const now = Date.parse("2026-12-22T19:10:00Z");
  const at = (minute: number) => `2026-12-22T19:${String(minute).padStart(2, "0")}:00Z`;
  const react = (login: string, content: string, minute: number) => ({ login, content, at: at(minute) });
  const nobody = { asked: [], reactions: [], reviews: [], commenters: [], busyApps: [], now };
  const of = (over: Partial<Parameters<typeof reviewingBots>[0]>) => reviewingBots({ ...nobody, ...over });

  test("a bot asked for a review is awaited for as long as GitHub lists it", () => {
    expect(of({ asked: ["Reviewer"] })).toEqual(["Reviewer"]);
    expect(of({})).toEqual([]);
  });

  test("eyes on the pull request mean at work until the bot reviews or reacts again", () => {
    const eyes = react("reviewer-a[bot]", "eyes", 1);
    expect(of({ reactions: [eyes] })).toEqual(["reviewer-a"]);
    expect(of({ reactions: [eyes, react("reviewer-a[bot]", "+1", 3)] })).toEqual([]);
    expect(of({ reactions: [eyes], reviews: [{ login: "reviewer-a", state: "COMMENTED", at: at(3) }] })).toEqual([]);
    // GitHub's times are whole seconds, so the answer can carry the time of the eyes.
    expect(of({ reactions: [eyes, react("reviewer-a[bot]", "+1", 1)] })).toEqual([]);
    expect(of({ reactions: [eyes], reviews: [{ login: "reviewer-a[bot]", state: "COMMENTED", at: at(1) }] })).toEqual([]);
    // Another bot's answer is not this one's, and a review from before the eyes is the round before.
    expect(of({ reactions: [eyes, react("reviewer-b[bot]", "+1", 3)] })).toEqual(["reviewer-a"]);
    expect(of({ reactions: [eyes], reviews: [{ login: "reviewer-a[bot]", state: "COMMENTED", at: at(0) }] })).toEqual(["reviewer-a"]);
  });

  test("a person's eyes, and eyes left behind long ago, hold nothing up", () => {
    expect(of({ reactions: [react("jlkendrick", "eyes", 9)] })).toEqual([]);
    expect(of({ reactions: [{ login: "reviewer-a[bot]", content: "eyes", at: "2026-12-22T18:30:00Z" }] })).toEqual([]);
  });

  test("a check run of a bot that speaks up here is its review, and any other app's is not", () => {
    expect(of({ busyApps: ["reviewer-a", "deploys"], commenters: ["jlkendrick", "reviewer-a[bot]"] })).toEqual(["reviewer-a"]);
    expect(of({ busyApps: ["reviewer-a"], reviews: [{ login: "Reviewer-A[bot]", state: "COMMENTED" }] })).toEqual(["reviewer-a"]);
    expect(of({ busyApps: ["jlkendrick"], commenters: ["jlkendrick"] })).toEqual([]);
  });

  test("a bot that shows it in more than one way is named once", () => {
    expect(of({ asked: ["reviewer-a[bot]"], reactions: [react("reviewer-a[bot]", "eyes", 9)], busyApps: ["reviewer-a"], commenters: ["reviewer-a[bot]"] })).toEqual(["reviewer-a"]);
  });
});
