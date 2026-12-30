import { createHmac } from "node:crypto";

import { beforeEach, describe, expect, test } from "bun:test";

import { bodyWithin } from "../body";
import { advance, declareChain, readChain, startChain } from "../chain";
import type { Db } from "../db";
import { handleWebhook, reportOf, signedBy, webhookSecret } from "../webhook";
import { FakeGitHub, openThreads } from "./fake-github";
import { testDb } from "./pglite";
import { makeRow } from "./rows";

const SECRET = "a-webhook-secret-long-enough";
const sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("the signature", () => {
  test("a secret that is too short counts as none", () => {
    expect(webhookSecret({})).toBeNull();
    expect(webhookSecret({ GITHUB_WEBHOOK_SECRET: "short" })).toBeNull();
    expect(webhookSecret({ GITHUB_WEBHOOK_SECRET: ` ${SECRET} ` })).toBe(SECRET);
  });

  test("only GitHub's signature of this exact body passes", () => {
    const body = '{"zen":"Keep it logically awesome."}';
    expect(signedBy(SECRET, body, sign(body))).toBe(true);
    expect(signedBy(SECRET, `${body} `, sign(body))).toBe(false);
    expect(signedBy(SECRET, body, sign(body, "another-secret-long-enough"))).toBe(false);
    expect(signedBy(SECRET, body, sign(body).replace("sha256=", "sha1="))).toBe(false);
    expect(signedBy(SECRET, body, "sha256=zz")).toBe(false);
    expect(signedBy(SECRET, body, null)).toBe(false);
  });
});

describe("the size of a report", () => {
  const url = "https://backboard.example.com/api/github/webhook";
  const post = (body: BodyInit | null, headers: Record<string, string> = {}) => new Request(url, { method: "POST", body, headers });

  test("a body up to the limit is read whole", async () => {
    expect(await bodyWithin(post("12345"), 5)).toBe("12345");
    expect(await bodyWithin(post(null), 5)).toBe("");
  });

  test("a character cut in two on the way arrives whole", async () => {
    const bytes = new TextEncoder().encode("a 👀 b");
    const parts = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 4));
        controller.enqueue(bytes.slice(4));
        controller.close();
      },
    });
    expect(await bodyWithin(post(parts), 100)).toBe("a 👀 b");
  });

  test("a body that says it is too long is not read", async () => {
    const request = post("123456", { "content-length": "6" });
    expect(await bodyWithin(request, 5)).toBeNull();
    expect(request.bodyUsed).toBe(false);
  });

  test("a body that never says how long it is, is let go at the limit", async () => {
    let sent = 0;
    let letGo = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1_000;
        controller.enqueue(new Uint8Array(1_000));
      },
      cancel() {
        letGo = true;
      },
    });
    expect(await bodyWithin(post(endless), 10_000)).toBeNull();
    expect(letGo).toBe(true);
    expect(sent).toBeLessThan(20_000);
  });
});

describe("what an event is about", () => {
  const repository = { full_name: "court-vision/backend" };

  test("events about a pull request name it", () => {
    for (const event of ["pull_request", "pull_request_review", "pull_request_review_thread"]) {
      expect(reportOf(event, { repository, pull_request: { number: 226 } })).toEqual({ kind: "pr", repo: "court-vision/backend", pr: 226 });
    }
    expect(reportOf("issue_comment", { repository, issue: { number: 226, pull_request: {} } })).toEqual({ kind: "pr", repo: "court-vision/backend", pr: 226 });
    expect(reportOf("issue_comment", { repository, issue: { number: 12 } })).toBeNull(); // a plain issue
  });

  test("events about a commit name it, and say whether it is a head or a deployed commit", () => {
    expect(reportOf("check_run", { repository, check_run: { head_sha: "abc" } })).toEqual({ kind: "head", repo: "court-vision/backend", sha: "abc" });
    expect(reportOf("check_suite", { repository, check_suite: { head_sha: "abc" } })).toEqual({ kind: "head", repo: "court-vision/backend", sha: "abc" });
    expect(reportOf("status", { repository, sha: "abc" })).toEqual({ kind: "head", repo: "court-vision/backend", sha: "abc" });
    // An app's check says which pull requests it is about. What CI says of a commit is about that commit alone.
    const check = (slug: string) => ({ head_sha: "abc", app: { slug }, pull_requests: [{ number: 226 }, {}] });
    for (const event of ["check_run", "check_suite"]) {
      expect(reportOf(event, { repository, [event]: check("reviewer-a") })).toEqual({ kind: "head", repo: "court-vision/backend", sha: "abc", prs: [226] });
      expect(reportOf(event, { repository, [event]: check("github-actions") })).toEqual({ kind: "head", repo: "court-vision/backend", sha: "abc" });
    }
    expect(reportOf("deployment_status", { repository, deployment: { sha: "abc" } })).toEqual({ kind: "deploy", repo: "court-vision/backend", sha: "abc" });
  });

  test("anything else is about nothing", () => {
    expect(reportOf("push", { repository, sha: "abc" })).toBeNull();
    expect(reportOf("pull_request", { pull_request: { number: 226 } })).toBeNull();
    expect(reportOf("pull_request", { repository, pull_request: {} })).toBeNull();
    expect(reportOf("status", { repository })).toBeNull();
  });
});

describe("a report from GitHub", () => {
  let db: Db;
  let gh: FakeGitHub;
  const deps = () => ({ secret: SECRET, github: gh, getDb: async () => db });
  const send = (event: string, payload: unknown, over: Partial<Parameters<typeof handleWebhook>[1]> = {}) => {
    const body = JSON.stringify(payload);
    return handleWebhook({ event, signature: sign(body), body }, { ...deps(), ...over });
  };

  beforeEach(async () => {
    db = await testDb();
    gh = new FakeGitHub();
    gh.add("court-vision/backend#226");
    gh.add("court-vision/cron-runner#19");
    await makeRow(db, { id: "work", title: "Work" });
    await declareChain(db, {
      row: "work",
      steps: [
        { key: "api", pr: "court-vision/backend#226" },
        { key: "cron", pr: "court-vision/cron-runner#19", after: ["api"], done: [] },
      ],
    });
  });

  test("is turned away without the secret or with a wrong signature", async () => {
    const body = JSON.stringify({ zen: "x" });
    expect((await handleWebhook({ event: "ping", signature: sign(body), body }, { ...deps(), secret: null })).status).toBe(503);
    expect((await handleWebhook({ event: "ping", signature: sign(body, "another-secret-long-enough"), body }, deps())).status).toBe(401);
    expect((await handleWebhook({ event: "ping", signature: null, body }, deps())).status).toBe(401);
    expect(gh.reads.pull).toBe(0);
  });

  test("a ping is answered, and an event about nothing here is ignored without reading GitHub", async () => {
    expect(await send("ping", { zen: "x" })).toEqual({ status: 200, body: { ok: true, pong: true } });
    expect(await send("push", { repository: { full_name: "court-vision/backend" } })).toEqual({ status: 200, body: { ok: true, ignored: true } });
    expect(await send("pull_request", { repository: { full_name: "court-vision/backend" }, pull_request: { number: 1 } })).toEqual({
      status: 200,
      body: { ok: true, steps: 0 },
    });
    expect(gh.reads.pull).toBe(0);
    const body = "not json";
    expect((await handleWebhook({ event: "pull_request", signature: sign(body), body }, deps())).status).toBe(400);
  });

  test("moves a started chain: a review lands, the step merges, its deploy finishes, the next one merges", async () => {
    await startChain(db, "work", "jlkendrick");
    const backend = { full_name: "court-vision/backend" };
    gh.get("court-vision/backend", 226)!.threads = openThreads(1);

    let handled = await send("pull_request_review", { repository: backend, pull_request: { number: 226 } });
    expect(handled.status).toBe(200);
    expect((await readChain(db, "work"))?.steps.map((s) => s.state)).toEqual(["blocked", "pending"]);

    gh.get("court-vision/backend", 226)!.threads = openThreads(0);
    handled = await send("pull_request_review_thread", { repository: backend, pull_request: { number: 226 } });
    expect(handled.body).toMatchObject({ ok: true, rows: { work: { merged: ["court-vision/backend#226"] } } });

    gh.get("court-vision/backend", 226)!.deployments = [{ environment: "court-vision / production", state: "success" }];
    handled = await send("deployment_status", { repository: backend, deployment: { sha: "merge-court-vision/backend#226" } });
    expect(handled.body).toMatchObject({ rows: { work: { merged: ["court-vision/cron-runner#19"] } } });
    expect((await readChain(db, "work"))?.steps.map((s) => s.state)).toEqual(["done", "done"]);
  });

  test("a bot's comment is looked at once more, since GitHub never reports the emoji that comes after it", async () => {
    const looks: { about: string; look: () => Promise<void> }[] = [];
    const later = (about: string, look: () => Promise<void>) => void looks.push({ about, look });
    const comment = (login: string) => ({
      repository: { full_name: "court-vision/backend" },
      issue: { number: 226, pull_request: {} },
      comment: { user: { login } },
    });
    const pull = gh.get("court-vision/backend", 226)!;
    pull.reactions = [{ login: "reviewer-a[bot]", content: "eyes", at: new Date().toISOString() }];
    await startChain(db, "work", "jlkendrick");

    await send("issue_comment", comment("jlkendrick"), { later });
    expect(looks).toEqual([]);
    await send("issue_comment", comment("reviewer-a[bot]"), { later });
    expect(looks.map((one) => one.about)).toEqual(["court-vision/backend#226"]);
    expect((await readChain(db, "work"))?.steps[0]).toMatchObject({ state: "waiting" });

    // The thumb goes up a few seconds after the comment, and no report comes with it.
    pull.reactions.push({ login: "reviewer-a[bot]", content: "+1", at: new Date(Date.now() + 3_000).toISOString() });
    await looks[0].look();
    expect(gh.merges).toEqual(["court-vision/backend#226"]);

    // A pull request no chain has is not looked at again.
    await send("issue_comment", { ...comment("reviewer-a[bot]"), issue: { number: 1, pull_request: {} } }, { later });
    expect(looks).toHaveLength(1);
  });

  test("a bot's check on an older commit is its review, and is heard after a push", async () => {
    const backend = { full_name: "court-vision/backend" };
    const older = (slug: string) => ({ repository: backend, check_run: { head_sha: "c1", app: { slug }, pull_requests: [{ number: 226 }] } });
    const pull = gh.get("court-vision/backend", 226)!;
    pull.commits = ["c1", pull.headSha];
    await declareChain(db, { row: "work", steps: [{ key: "api", pr: "court-vision/backend#226", done: [], reviews: [{ any_of: ["reviewer-a"] }] }] });
    await startChain(db, "work", "jlkendrick");
    await advance(db, gh, "work");
    expect((await readChain(db, "work"))?.steps[0]).toMatchObject({ state: "waiting" });

    pull.runs = { c1: [{ app: "reviewer-a", conclusion: "success", title: null }] };
    expect(await send("check_run", older("github-actions"))).toMatchObject({ body: { steps: 0 } });
    expect(await send("check_run", older("reviewer-a"))).toMatchObject({ body: { rows: { work: { merged: ["court-vision/backend#226"] } } } });

    // A step that asks for no review has no use for it.
    gh.add("court-vision/backend#227");
    await makeRow(db, { id: "other", title: "Other" });
    await declareChain(db, { row: "other", steps: [{ key: "api", pr: "court-vision/backend#227", reviews: [] }] });
    await advance(db, gh, "other");
    expect(await send("check_run", { repository: backend, check_run: { head_sha: "c1", app: { slug: "reviewer-a" }, pull_requests: [{ number: 227 }] } })).toMatchObject({ body: { steps: 0 } });
  });

  test("an edited description reaches its step, also one that is done", async () => {
    const pull = gh.add("court-vision/docs#14", { state: "closed", merged: true, mergeSha: "m14", body: "The tracking rule." });
    await declareChain(db, { row: "work", steps: [{ key: "rule", pr: "court-vision/docs#14", done: [] }] });
    await send("pull_request", { action: "closed", repository: { full_name: "court-vision/docs" }, pull_request: { number: 14 } });
    expect((await readChain(db, "work"))?.steps[0]).toMatchObject({ state: "done", summary: "The tracking rule." });

    pull.body = "## What this does\n\nNew threads keep a row in Backboard.";
    const handled = await send("pull_request", { action: "edited", repository: { full_name: "court-vision/docs" }, pull_request: { number: 14 } });
    expect(handled).toEqual({ status: 200, body: { ok: true, rows: { work: { merged: [], changed: [], errors: [] } } } });
    expect((await readChain(db, "work"))?.steps[0]).toMatchObject({ state: "done", summary: "New threads keep a row in Backboard." });
  });

  test("a burst of reports about one pull request has it read twice, however many there are", async () => {
    await advance(db, gh, "work");
    const before = gh.reads.pull;
    const check = { repository: { full_name: "court-vision/backend" }, check_run: { head_sha: "head-court-vision/backend#226" } };
    const handled = await Promise.all(Array.from({ length: 12 }, () => send("check_run", check)));
    expect(handled.every(({ status, body }) => status === 200 && body.ok === true)).toBe(true);
    // Once for the first, and once for all that came while it was read.
    expect(gh.reads.pull).toBe(before + 2);
  });

  test("answers with a failing status when GitHub cannot be read, and the step is read again by itself", async () => {
    gh.down = true;
    const handled = await send("pull_request", { repository: { full_name: "court-vision/backend" }, pull_request: { number: 226 } });
    expect(handled.status).toBe(502);
    expect(handled.body.ok).toBe(false);
    expect((await readChain(db, "work"))?.steps[0].unread).toMatchObject({ limit: false });
    const none = await send("pull_request", { repository: { full_name: "court-vision/backend" }, pull_request: { number: 226 } }, { github: null });
    expect(none.status).toBe(503);
  });
});
