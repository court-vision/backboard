import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { advance, checkSteps, declareChain, readChain, startChain, stopChain, type StepInput } from "../chain";
import { chainStatus, heldByReviews } from "../chain-status";
import type { Review } from "../checks";
import type { Db } from "../db";
import { reviewersOf } from "../facts";
import { MIGRATIONS } from "../migrations";
import { checkReviews, reviewVerdict, signedAs, unaskedVerdict, type ReviewAsk, type Seen } from "../reviews";
import { UserError } from "../user-error";
import { FakeGitHub, openThreads, type FakePull } from "./fake-github";
import { testDb } from "./pglite";
import { makeRow } from "./rows";

const BOT = "reviewer-a[bot]";
const SIGNER = "The second reader";
const AUTHOR = "jlkendrick"; // whom the stand-in GitHub has open every pull request

const minutes = (from: number) => new Date(Date.now() + from * 60_000).toISOString();
const signed = (verdict: string, name = SIGNER) => `## ${name}\n\n**Verdict:** ${verdict}\n\nWhat it read, and why.`;
/** A review as the client gives it, of a commit, sent by the author's own login when it is signed. */
const review = (state: string, input: Partial<Review> = {}): Review => ({ login: BOT, state, at: minutes(-10), ...input });
const signedReview = (verdict: "clear" | "fix first", input: Partial<Review> = {}): Review =>
  review("COMMENTED", { login: AUTHOR, signed: signedAs(signed(verdict)), ...input });

const ask = (...anyOf: string[]): ReviewAsk => ({ anyOf, why: null });
const seen = (input: Partial<Seen> = {}): Seen => ({ author: AUTHOR, reviews: [], reactions: [], reviewing: [], commits: ["a", "b", "c"], runs: new Map(), waivedAt: null, ...input });
const says = (of: ReviewAsk, input: Partial<Seen> = {}) => {
  const { state, note, waived } = reviewVerdict(of, seen(input));
  return `${state}${waived ? " (waived)" : ""}: ${note}`;
};

describe("declaring which reviews a pull request needs", () => {
  test("every entry is one review, and names who can give it", () => {
    expect(checkReviews("api", [{ any_of: [" reviewer-a[bot] ", "The  second\nreader", "Reviewer-A"], why: " It moves\nmoney. " }, { any_of: ["maya"] }])).toEqual([
      { anyOf: ["reviewer-a", SIGNER], why: "It moves money." },
      { anyOf: ["maya"], why: null },
    ]);
    expect(checkReviews("api", [])).toEqual([]);
  });

  test("nothing said is kept apart from none needed", () => {
    const of = (input: Partial<StepInput>) => checkSteps([{ key: "api", pr: "acme/api#1", ...input }])[0];
    expect(of({})).toMatchObject({ reviews: null });
    expect(of({ reviews: [] })).toMatchObject({ reviews: [] });
  });

  test("what nobody could give is refused, in words", () => {
    expect(() => checkReviews("api", [{}])).toThrow(UserError);
    expect(() => checkReviews("api", [{ any_of: ["  "] }])).toThrow(/Step "api": a review names in any_of who can give it/);
    expect(() => checkReviews("api", [{ any_of: ["a", "b", "c", "d", "e", "f"] }])).toThrow(/names 6 reviewers/);
    expect(() => checkReviews("api", Array.from({ length: 6 }, () => ({ any_of: ["a"] })))).toThrow(/asks for 6 reviews/);
    expect(() => checkReviews("api", [{ any_of: ["x".repeat(101)] }])).toThrow(/101 characters/);
    expect(() => checkReviews("api", [{ any_of: ["a"], why: "x".repeat(2_000) }])).toThrow(/the why of a review is 2000 characters/);
    expect(() => checkSteps([{ key: "hold", wait: { why: "Not yet.", event: "the job has run" }, reviews: [] }])).toThrow(/Those are a pull request's/);
  });
});

describe("a review that is signed in its text", () => {
  test("is by the reviewer its heading names, with the verdict under it", () => {
    expect(signedAs(signed("clear"))).toEqual({ name: SIGNER, clear: true });
    expect(signedAs(signed("fix first"))).toEqual({ name: SIGNER, clear: false });
    expect(signedAs(`\r\n# ${SIGNER} ##\r\nVerdict: Clear.\r\n`)).toEqual({ name: SIGNER, clear: true });
  });

  test("is no signature without both lines, in that order", () => {
    for (const text of ["", "Looks good", `## ${SIGNER}`, `## ${SIGNER}\n\nAll fine.\n\n**Verdict:** clear`, "**Verdict:** clear", signed("unclear"), signed("clearly not"), `> ## ${SIGNER}\n> **Verdict:** clear`]) {
      expect(signedAs(text)).toBeNull();
    }
  });
});

describe("where an asked review stands", () => {
  test("it waits until one of its names has reviewed", () => {
    const of = ask("reviewer-a", SIGNER);
    expect(reviewVerdict(of, seen())).toEqual({ check: `review:reviewer-a|${SIGNER}`, label: `Review by reviewer-a or ${SIGNER}`, state: "waiting", note: "none yet" });
    expect(says(of, { reviews: [review("COMMENTED", { login: "maya" })] })).toBe("waiting: none yet");
    expect(says(of, { reviews: [review("COMMENTED")] })).toBe("met: reviewer-a reviewed");
    expect(says(of, { reviews: [signedReview("clear")] })).toBe(`met: ${SIGNER} says clear`);
    expect(says(ask("REVIEWER-A[bot]"), { reviews: [review("APPROVED")] })).toBe("met: approved");
  });

  test("a heading typed with a curly apostrophe is the same name", () => {
    const by = review("COMMENTED", { login: AUTHOR, signed: signedAs(signed("clear", "Pat’s review")) });
    expect(says(ask("Pat's review"), { reviews: [by] })).toBe("met: says clear");
  });

  test("a signed review is its signer's, and the author's answers in threads are nobody's", () => {
    expect(says(ask(AUTHOR), { reviews: [review("COMMENTED", { login: AUTHOR }), signedReview("clear")] })).toBe("waiting: none yet");
  });

  test("the last side a reviewer took stands, and a dismissed review does not", () => {
    const no = review("CHANGES_REQUESTED");
    expect(says(ask("reviewer-a"), { reviews: [no] })).toBe("failed: asks for changes");
    expect(says(ask("reviewer-a"), { reviews: [no, review("COMMENTED")] })).toBe("failed: asks for changes");
    expect(says(ask("reviewer-a"), { reviews: [no, review("APPROVED")] })).toBe("met: approved");
    expect(says(ask("reviewer-a"), { reviews: [review("DISMISSED")] })).toBe("waiting: none yet");
    // What a dismissed review had taken the place of does not come back.
    expect(says(ask("reviewer-a"), { reviews: [no, review("DISMISSED")] })).toBe("waiting: none yet");
    expect(says(ask("reviewer-a"), { reviews: [review("COMMENTED"), no, review("DISMISSED")] })).toBe("met: reviewed");
    expect(says(ask("reviewer-a"), { reviews: [no, review("DISMISSED"), no] })).toBe("failed: asks for changes");
    expect(unaskedVerdict([], seen({ reviews: [no, review("DISMISSED")] }))).toEqual([]);
    expect(says(ask(SIGNER), { reviews: [signedReview("fix first")] })).toBe("failed: says fix first");
    expect(says(ask(SIGNER), { reviews: [signedReview("fix first"), signedReview("clear")] })).toBe("met: says clear");
    expect(says(ask(SIGNER), { reviews: [signedReview("clear"), signedReview("fix first")] })).toBe("failed: says fix first");
  });

  test("one of its names asking for a fix holds it, whatever the other said", () => {
    expect(says(ask("reviewer-a", SIGNER), { reviews: [review("APPROVED"), signedReview("fix first")] })).toBe(`failed: ${SIGNER} says fix first`);
  });

  test("a push keeps a review, and says how many commits came since", () => {
    const of = ask("reviewer-a");
    expect(says(of, { reviews: [review("COMMENTED", { sha: "c" })] })).toBe("met: reviewed");
    expect(says(of, { reviews: [review("COMMENTED", { sha: "b" })] })).toBe("met: reviewed, 1 commit ago");
    expect(says(of, { reviews: [review("COMMENTED", { sha: "a" })] })).toBe("met: reviewed, 2 commits ago");
    expect(says(of, { reviews: [review("COMMENTED", { sha: "gone" })] })).toBe("met: reviewed, of a commit that was replaced since");
  });

  test("a bot with nothing to say has reviewed by its thumb, or by its own check that passed", () => {
    const of = ask("reviewer-a");
    const run = (conclusion: string, title: string | null = null) => new Map([["b", [{ app: "reviewer-a", conclusion, title, prs: [1] }]]]);
    expect(says(of, { reactions: [{ login: BOT, content: "+1", at: minutes(-5) }] })).toBe("met: had nothing to say");
    expect(says(of, { reactions: [{ login: BOT, content: "eyes", at: minutes(-5) }] })).toBe("waiting: none yet");
    expect(says(of, { runs: run("success") })).toBe("met: had nothing to say, 1 commit ago");
    // A person's thumb is applause, and a run that stopped at a limit or was skipped read nothing.
    expect(says(ask("maya"), { reactions: [{ login: "maya", content: "+1", at: minutes(-5) }] })).toBe("waiting: none yet");
    for (const conclusion of ["neutral", "skipped", "cancelled", "failure"]) expect(says(of, { runs: run(conclusion) })).toBe("waiting: none yet");
  });

  test("while it waits it says who is at work, and what a bot says of why it did not review", () => {
    expect(says(ask("reviewer-a", "maya"), { reviewing: ["reviewer-a"] })).toBe("waiting: none yet (reviewer-a is reviewing now)");
    const runs = new Map([["c", [{ app: "reviewer-a", conclusion: "neutral", title: "Review limit reached", prs: [1] }]]]);
    expect(says(ask("reviewer-a", "maya"), { runs })).toBe("waiting: none yet (reviewer-a says: Review limit reached)");
  });

  test("a reviewer nobody asked for holds the step when they want a fix, and only then", () => {
    const of = [ask("reviewer-a")];
    expect(unaskedVerdict(of, seen({ reviews: [review("COMMENTED", { login: "maya" }), review("CHANGES_REQUESTED")] }))).toEqual([]);
    expect(unaskedVerdict(of, seen({ reviews: [review("CHANGES_REQUESTED", { login: "maya" }), signedReview("fix first", { sha: "a" })] }))).toEqual([
      { check: "review", label: "Reviews", state: "failed", note: `maya asks for changes, ${SIGNER} says fix first, 2 commits ago` },
    ]);
    expect(unaskedVerdict([], seen({ reviews: [signedReview("fix first"), signedReview("clear")] }))).toEqual([]);
  });

  test("the owner's leave covers what was there when he gave it, and not a fix asked for since", () => {
    const of = ask("reviewer-a", SIGNER);
    const waivedAt = minutes(-5);
    expect(says(of, { waivedAt })).toBe("met (waived): you went ahead without it");
    expect(says(of, { waivedAt, reviews: [signedReview("fix first")] })).toBe(`met (waived): you went ahead without it (${SIGNER} says fix first)`);
    expect(says(of, { waivedAt, reviews: [signedReview("fix first", { at: minutes(-1) })] })).toBe(`failed: ${SIGNER} says fix first`);
    // One that is there needs no leave.
    expect(says(of, { waivedAt, reviews: [review("APPROVED")] })).toBe("met: reviewer-a approved");
    expect(unaskedVerdict([], seen({ waivedAt, reviews: [signedReview("fix first")] }))).toMatchObject([{ state: "met", waived: true }]);
    expect(unaskedVerdict([], seen({ waivedAt, reviews: [signedReview("fix first", { at: minutes(-1) })] }))).toMatchObject([{ state: "failed" }]);
  });
});

test("the screen lists a signed review by its heading, and a bot that had nothing to say", () => {
  const base = { author: AUTHOR, asked: [], reviewing: [], threads: [] };
  expect(reviewersOf({ ...base, reviews: [signedReview("fix first")], quiet: ["reviewer-a"] })).toEqual([
    { login: SIGNER, said: "fix", open: 0, resolved: 0 },
    { login: "reviewer-a", said: "quiet", open: 0, resolved: 0 },
  ]);
  expect(reviewersOf({ ...base, reviews: [signedReview("fix first"), signedReview("clear")], quiet: [SIGNER], reviewing: ["reviewer-a"] })).toEqual([
    { login: SIGNER, said: "clear", open: 0, resolved: 0 },
    { login: "reviewer-a", said: "reviewing", open: 0, resolved: 0 },
  ]);
});

describe("a chain whose pull request needs a review", () => {
  let db: Db;
  let gh: FakeGitHub;
  let pull: FakePull;

  const declare = (input: Partial<StepInput> = {}) =>
    declareChain(db, { row: "work", steps: [{ key: "api", pr: "acme/api#1", reviews: [{ any_of: ["reviewer-a", SIGNER], why: "It is a large change." }], done: [], ...input }] });
  const step = async () => (await readChain(db, "work"))!.steps[0];
  const status = async () => chainStatus((await readChain(db, "work"))!, () => "api");
  const held = async () => heldByReviews((await readChain(db, "work"))!);

  beforeEach(async () => {
    db = await testDb();
    gh = new FakeGitHub();
    await makeRow(db, { id: "work", title: "Work" });
    pull = gh.add("acme/api#1");
  });
  afterEach(() => expect(gh.merges.length).toBeLessThan(2));

  test("is not ready until the review is there, and a started one merges once it is", async () => {
    await declare();
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "waiting", reviews: [{ anyOf: ["reviewer-a", SIGNER], why: "It is a large change." }] });
    expect(await status()).toMatchObject({ state: "checking", label: "Waiting for reviews", why: [`api: Review by reviewer-a or ${SIGNER}: none yet`] });
    expect(await held()).toBe(true);

    await startChain(db, "work", "maya");
    await advance(db, gh, "work");
    expect(gh.merges).toEqual([]);

    pull.reviews = [signedReview("fix first")];
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "blocked", facts: { reviewers: [{ login: SIGNER, said: "fix" }] } });
    expect(gh.merges).toEqual([]);

    pull.reviews.push(signedReview("clear"));
    await advance(db, gh, "work");
    expect(gh.merges).toEqual(["acme/api#1"]);
    // What let it merge stays on the step.
    expect(await step()).toMatchObject({ state: "done", checks: [{ check: "ci" }, { check: "threads" }, { note: `${SIGNER} says clear` }, { check: "merged" }] });
    expect(await held()).toBe(false);
  });

  test("the commits' own checks are read only for a review nothing else answers", async () => {
    pull.commits = ["old", pull.headSha];
    pull.runs.old = [{ app: "reviewer-a", conclusion: "success", title: "Review done" }];
    await declare();
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "ready", facts: { reviewers: [{ login: "reviewer-a", said: "quiet" }] } });
    expect((await step()).checks.at(-1)?.note).toBe("reviewer-a had nothing to say, 1 commit ago");
    expect(gh.reads).toMatchObject({ commits: 1, appRuns: 2 });

    pull.reviews = [review("COMMENTED", { sha: "old" })];
    await advance(db, gh, "work");
    expect((await step()).checks.at(-1)?.note).toBe("reviewer-a reviewed, 1 commit ago");
    expect(gh.reads).toMatchObject({ commits: 2, appRuns: 2 });

    // One that needs no review reads neither when nobody said so, and holds for a fix all the same when somebody did.
    await declare({ reviews: undefined });
    await advance(db, gh, "work");
    expect(gh.reads).toMatchObject({ commits: 2, appRuns: 2 });
    pull.reviews.push(review("CHANGES_REQUESTED"));
    await declare({ reviews: [] });
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "blocked", note: "Reviews: reviewer-a asks for changes" });
    expect(gh.reads).toMatchObject({ commits: 3, appRuns: 2 });
  });

  test("a check on a commit that came from another pull request is about that one", async () => {
    const quiet = { app: "reviewer-a", conclusion: "success", title: "Review done" };
    const other = gh.add("acme/api#2", { runs: { shared: [quiet] } });
    pull.commits = ["shared", pull.headSha];
    await declare({ reviews: [{ any_of: ["reviewer-a"] }] });
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "waiting", note: "Review by reviewer-a: none yet" });

    // Once the other one is closed, GitHub no longer says whose the check was.
    other.state = "closed";
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "waiting" });

    pull.runs.shared = [quiet];
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "ready" });

    // Of a merged one nothing is decided any more, and the screen goes on showing who had nothing to say.
    Object.assign(pull, { state: "closed", merged: true, mergeSha: "m1" });
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "done", facts: { reviewers: [{ login: "reviewer-a", said: "quiet" }] } });
  });

  test("no commit's checks are read for a reviewer that can have none", async () => {
    await declare({ reviews: [{ any_of: [SIGNER] }] });
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "waiting", note: `Review by ${SIGNER}: none yet` });
    expect(gh.reads).toMatchObject({ commits: 1, appRuns: 0 });
  });

  test("with a review that cannot be read, the step stays as it stood", async () => {
    await declare();
    gh.broken.add("reviews");
    expect((await advance(db, gh, "work")).errors).toHaveLength(1);
    expect(await step()).toMatchObject({ state: "pending", checkedAt: null });
  });

  test("the owner goes ahead past the reviews, and past nothing else", async () => {
    pull.threads = openThreads(2, "reviewer-a");
    pull.reviews = [signedReview("fix first")];
    pull.ci = { total: 2, pending: ["build"], failed: [] };
    await declare();
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "blocked" });

    await startChain(db, "work", "maya", { waive: true });
    await advance(db, gh, "work");
    expect(await readChain(db, "work")).toMatchObject({ startedBy: "maya", waivedAt: expect.any(String) });
    expect(await step()).toMatchObject({ state: "waiting", note: "CI: 1 of 2 still running: build" });
    expect(await held()).toBe(false);

    // Something found after his press is news to him.
    pull.threads.push({ by: "reviewer-a", resolved: false, at: minutes(1) });
    pull.ci = { total: 2, pending: [], failed: [] };
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "blocked", note: "Review threads: 1 open" });
    expect(await held()).toBe(true);

    pull.threads.pop();
    await advance(db, gh, "work");
    expect(gh.merges).toEqual(["acme/api#1"]);
    expect((await step()).checks).toMatchObject([
      { check: "ci", state: "met" },
      { check: "threads", state: "met", note: "you went ahead with 2 open", waived: true },
      { state: "met", note: `you went ahead without it (${SIGNER} says fix first)`, waived: true },
      { check: "merged" },
    ]);
  });

  test("what came in since the screen was last told holds too", async () => {
    await declare();
    await advance(db, gh, "work");
    expect(await held()).toBe(true);
    await db.query(`update chain_steps set checked_at = now() - interval '5 minutes'`);
    pull.reviews = [signedReview("fix first", { at: minutes(-2) })];
    await startChain(db, "work", "maya", { waive: true });
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "blocked" });

    // Now he has seen it.
    await startChain(db, "work", "maya", { waive: true });
    await advance(db, gh, "work");
    expect(gh.merges).toEqual(["acme/api#1"]);
  });

  test("he can say so of a chain that already runs, and it does not outlast the start", async () => {
    await declare({ reviews: [{ any_of: ["maya"] }] });
    await startChain(db, "work", "maya");
    await advance(db, gh, "work");
    expect(await step()).toMatchObject({ state: "waiting" });

    pull.ci = { total: 1, pending: ["build"], failed: [] };
    await startChain(db, "work", "maya", { waive: true });
    expect((await readChain(db, "work"))!.waivedAt).toBeString();
    await stopChain(db, "work");
    expect((await readChain(db, "work"))!.waivedAt).toBeNull();
    await startChain(db, "work", "maya");
    expect((await readChain(db, "work"))!.waivedAt).toBeNull();

    // His leave was for the chain as it was.
    await startChain(db, "work", "maya", { waive: true });
    await declare({ reviews: [{ any_of: ["maya"] }] });
    expect(await readChain(db, "work")).toMatchObject({ startedAt: null, waivedAt: null });
    pull.ci = { total: 1, pending: [], failed: [] };
    await startChain(db, "work", "maya");
    await advance(db, gh, "work");
    expect(gh.merges).toEqual([]);
  });

  test("a stop that comes while GitHub is read takes his leave back with it", async () => {
    await declare();
    await startChain(db, "work", "maya", { waive: true });
    const threads = gh.threads.bind(gh);
    gh.threads = async (repo, pr) => {
      gh.threads = threads;
      // Stopped and started again without the leave, between the read and the merge.
      await stopChain(db, "work");
      await startChain(db, "work", "maya");
      return threads(repo, pr);
    };
    await advance(db, gh, "work");
    expect(gh.merges).toEqual([]);
  });
});

test("a chain from before keeps the reviewers its checks named", async () => {
  const db = await testDb();
  await makeRow(db, { id: "work", title: "Work" });
  await declareChain(db, { row: "work", steps: [{ key: "api", pr: "acme/api#1" }, { key: "web", pr: "acme/web#2" }] });
  await db.query(`update chain_steps set ready = '["ci", "reviewed:maya", "threads", "reviewed:reviewer-a"]' where key = 'api'`);
  const move = MIGRATIONS.find((one) => one.name === "0010_chain_reviews")!;
  await db.query(move.statements.at(-1) as string);
  expect((await readChain(db, "work"))!.steps).toMatchObject([
    { key: "api", ready: ["ci", "threads"], reviews: [{ anyOf: ["maya"], why: null }, { anyOf: ["reviewer-a"], why: null }] },
    { key: "web", ready: ["ci", "threads"], reviews: null },
  ]);
});
