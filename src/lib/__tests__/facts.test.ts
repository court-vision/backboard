import { describe, expect, test } from "bun:test";

import { onlyCommented, reviewersOf } from "../facts";

const review = (login: string, state: string) => ({ login, state });
const thread = (by: string | null, resolved: boolean) => ({ by, resolved });

describe("who reviewed a pull request", () => {
  test("each reviewer, with the last side they took and their own threads", () => {
    expect(
      reviewersOf({
        author: "jlkendrick",
        asked: ["someone-else"],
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
    const base = { author: "jlkendrick", asked: [], reviews: [review("jlkendrick", "COMMENTED")] };
    expect(reviewersOf({ ...base, threads: [] })).toEqual([]);
    expect(reviewersOf({ ...base, threads: [thread("jlkendrick", false)] })).toEqual([{ login: "jlkendrick", said: "reviewed", open: 1, resolved: 0 }]);
  });

  test("a reviewer asked again keeps what they said, and a deleted account's thread is nobody's", () => {
    expect(
      reviewersOf({ author: null, asked: ["coderabbitai"], reviews: [review("coderabbitai[bot]", "DISMISSED")], threads: [thread(null, false)] }),
    ).toEqual([{ login: "coderabbitai", said: "dismissed", open: 0, resolved: 0 }]);
  });

  test("who only commented leaves out the author and every reviewer, and keeps one who was asked and only commented", () => {
    const reviewers = reviewersOf({ author: "jlkendrick", asked: ["greptile-apps[bot]"], reviews: [review("coderabbitai[bot]", "COMMENTED")], threads: [] });
    expect(onlyCommented("jlkendrick", ["jlkendrick", "coderabbitai[bot]", "vercel[bot]", "greptile-apps[bot]"], reviewers)).toEqual(["vercel", "greptile-apps"]);
  });
});
