import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { githubClient, githubFromEnv, GitHubError, GitHubLimit, githubToken, graphqlUrl } from "../github";
import { GitHubMemory, sharedMemory } from "../github-memory";

type Call = { method: string; path: string; body: unknown; auth: string | null; mark: string | null };
type Reply = { status?: number; body: unknown; headers?: Record<string, string> };

/** A GitHub API made of canned answers, keyed by "METHOD path". */
function stub(
  answers: Record<string, Reply | ((call: Call) => Reply)>,
  api = "https://api.github.test/",
  memory = new GitHubMemory(),
) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
      mark: new Headers(init?.headers).get("if-none-match"),
    };
    calls.push(call);
    const found = answers[`${call.method} ${call.path}`];
    if (!found) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    const answer = typeof found === "function" ? found(call) : found;
    return new Response(answer.status === 304 ? null : JSON.stringify(answer.body), { status: answer.status ?? 200, headers: answer.headers });
  }) as typeof fetch;
  return { calls, github: githubClient("a-token", { api, fetchImpl, baseMovedWaitMs: 0, memory }) };
}

const R = "/repos/court-vision/backend";

describe("the GitHub client", () => {
  test("the token comes from the environment, and without one there is no client", () => {
    expect(githubToken({})).toBeNull();
    expect(githubToken({ BACKBOARD_GITHUB_TOKEN: " abc " })).toBe("abc");
    expect(githubFromEnv({})).toBeNull();
    expect(githubFromEnv({ BACKBOARD_GITHUB_TOKEN: "abc" })).not.toBeNull();
  });

  test("reads a pull request, and tells an open one's trial merge commit from a real one", async () => {
    const open = { state: "open", merged: false, draft: true, mergeable: null, head: { sha: "h1" }, merge_commit_sha: "trial", title: "Add the route", body: "Adds the route." };
    const { github, calls } = stub({
      [`GET ${R}/pulls/226`]: { body: open },
      [`GET ${R}/pulls/227`]: { body: { ...open, state: "closed", merged: true, draft: false, mergeable: true, merge_commit_sha: "m1" } },
    });
    const read = await github.pull("court-vision/backend", 226);
    expect(read).toMatchObject({ state: "open", merged: false, draft: true, mergeable: null, headSha: "h1", mergeSha: null, title: "Add the route", body: "Adds the route." });
    // GitHub left out everything else, which reads as unknown and never as a failure.
    expect(read?.about).toEqual({ author: null, branch: null, base: null, openedAt: null, mergedAt: null, additions: 0, deletions: 0, files: 0, commits: 0 });
    expect(read?.asked).toEqual([]);
    expect(await github.pull("court-vision/backend", 227)).toMatchObject({ state: "closed", merged: true, mergeSha: "m1" });
    expect(await github.pull("court-vision/backend", 1)).toBeNull();
    expect(calls[0].auth).toBe("Bearer a-token");
  });

  test("reads a pull request's size, its branches, who opened it and who was asked for a review", async () => {
    const { github } = stub({
      [`GET ${R}/pulls/226`]: {
        body: {
          state: "closed",
          merged: true,
          head: { sha: "h1", ref: "claude/work" },
          base: { ref: "main" },
          merge_commit_sha: "m1",
          title: "Add the route",
          body: null,
          user: { login: "jlkendrick" },
          created_at: "2026-12-14T03:00:00Z",
          merged_at: "2026-12-14T07:02:11Z",
          additions: 412,
          deletions: 38,
          changed_files: 9,
          commits: 3,
          requested_reviewers: [{ login: "Reviewer", type: "Bot" }, { login: "pat", type: "User" }],
          requested_teams: [{ name: "Owners" }],
        },
      },
    });
    const read = await github.pull("court-vision/backend", 226);
    expect(read?.about).toEqual({
      author: "jlkendrick",
      branch: "claude/work",
      base: "main",
      openedAt: "2026-12-14T03:00:00Z",
      mergedAt: "2026-12-14T07:02:11Z",
      additions: 412,
      deletions: 38,
      files: 9,
      commits: 3,
    });
    expect(read?.asked).toEqual(["Reviewer", "pat", "Owners"]);
    expect(read?.askedBots).toEqual(["Reviewer"]);
  });

  const CI = (sha: string) => ({
    runs: `GET ${R}/commits/${sha}/check-runs?filter=latest&per_page=100&page=1`,
    statuses: `GET ${R}/commits/${sha}/status?per_page=100&page=1`,
    suites: `GET ${R}/commits/${sha}/check-suites?per_page=100&page=1`,
  });
  // What GitHub opens on every commit for each installed app, used or not.
  const idle = (slug: string) => ({ id: 900, status: "queued", conclusion: null, latest_check_runs_count: 0, app: { slug, name: slug } });

  test("counts check runs and commit statuses together", async () => {
    const { github } = stub({
      [CI("h1").runs]: {
        body: {
          check_runs: [
            { name: "build", status: "completed", conclusion: "success", html_url: "https://github.com/court-vision/backend/runs/1", check_suite: { id: 1 } },
            { name: "lint", status: "completed", conclusion: "skipped", check_suite: { id: 1 } },
            { name: "tests", status: "in_progress", conclusion: null, check_suite: { id: 1 } },
            { id: 14, name: "deploy preview", status: "completed", conclusion: "failure", started_at: "2026-12-27T20:00:00Z", html_url: "javascript:alert(1)", check_suite: { id: 2 } },
          ],
        },
      },
      [CI("h1").statuses]: {
        body: { statuses: [{ context: "Vercel", state: "success", target_url: "https://vercel.com/x" }, { context: "CodeRabbit", state: "pending" }, { context: "old-ci", state: "error" }] },
      },
      [CI("h1").suites]: {
        body: {
          check_suites: [
            { id: 1, status: "in_progress", conclusion: null, latest_check_runs_count: 3, app: { slug: "github-actions", name: "GitHub Actions" } },
            { id: 2, status: "completed", conclusion: "failure", latest_check_runs_count: 1, app: { slug: "vercel", name: "Vercel" } },
            idle("sentry"),
          ],
        },
      },
    });
    // The running suite is already counted through its run "tests", and the idle one is nobody's.
    expect(await github.ci("court-vision/backend", "h1")).toEqual({
      total: 7,
      pending: ["tests", "CodeRabbit"],
      failed: ["deploy preview", "old-ci"],
      checks: [
        { name: "build", state: "passed", url: "https://github.com/court-vision/backend/runs/1" },
        { name: "lint", state: "skipped", url: null },
        { name: "tests", state: "running", url: null },
        // Any app can write a check's address, and only a plain https one becomes a link.
        { name: "deploy preview", state: "failed", url: null },
        { name: "Vercel", state: "passed", url: "https://vercel.com/x" },
        { name: "CodeRabbit", state: "running", url: null },
        { name: "old-ci", state: "failed", url: null },
      ],
      failedRuns: [
        { name: "deploy preview", id: 14, startedAt: "2026-12-27T20:00:00Z", again: "no" },
        { name: "old-ci", id: null, startedAt: null, again: "no" },
      ],
      busyApps: [],
    });
  });

  test("a failed job can be run again once all of its workflow has finished, and only a job of GitHub Actions can", async () => {
    const run = (id: number, name: string, suite: number, slug: string) => ({ id, name, status: "completed", conclusion: "failure", started_at: "2026-12-27T20:00:00Z", app: { slug }, check_suite: { id: suite } });
    const { github } = stub({
      [CI("h7").runs]: { body: { check_runs: [run(1, "contract", 1, "github-actions"), run(2, "tests", 2, "github-actions"), run(3, "review", 3, "reviewer-a")] } },
      [CI("h7").statuses]: { body: { statuses: [] } },
      [CI("h7").suites]: {
        body: {
          check_suites: [
            { id: 1, status: "completed", conclusion: "failure", latest_check_runs_count: 1, app: { slug: "github-actions", name: "GitHub Actions" } },
            { id: 2, status: "in_progress", conclusion: null, latest_check_runs_count: 2, app: { slug: "github-actions", name: "GitHub Actions" } },
            { id: 3, status: "completed", conclusion: "failure", latest_check_runs_count: 1, app: { slug: "reviewer-a", name: "A" } },
          ],
        },
      },
    });
    expect((await github.ci("court-vision/backend", "h7")).failedRuns.map((one) => [one.name, one.again])).toEqual([
      ["contract", "yes"],
      ["tests", "busy"],
      ["review", "no"],
    ]);
  });

  test("names the apps with a check run still going, apart from GitHub Actions", async () => {
    const { github } = stub({
      [CI("h6").runs]: {
        body: {
          check_runs: [
            { name: "tests", status: "in_progress", conclusion: null, app: { slug: "github-actions" } },
            { name: "Review", status: "queued", conclusion: null, app: { slug: "reviewer-a" } },
            { name: "Summary", status: "in_progress", conclusion: null, app: { slug: "reviewer-a" } },
            { name: "Another review", status: "completed", conclusion: "neutral", app: { slug: "reviewer-b" } },
          ],
        },
      },
      [CI("h6").statuses]: { body: { statuses: [] } },
      [CI("h6").suites]: { body: { check_suites: [] } },
    });
    const ci = await github.ci("court-vision/backend", "h6");
    expect(ci.busyApps).toEqual(["reviewer-a"]);
    // A bot that stopped at its limit lets a merge through, and is not shown as if it had passed.
    expect(ci).toMatchObject({ failed: [], checks: [{}, {}, {}, { name: "Another review", state: "skipped" }] });
  });

  test("a workflow with jobs still to come is still running, even when every job so far passed", async () => {
    const { github } = stub({
      [CI("h2").runs]: { body: { check_runs: [{ name: "lint", status: "completed", conclusion: "success", check_suite: { id: 1 } }] } },
      [CI("h2").statuses]: { body: { statuses: [] } },
      [CI("h2").suites]: {
        body: {
          check_suites: [
            { id: 1, status: "in_progress", conclusion: null, latest_check_runs_count: 1, app: { slug: "github-actions", name: "GitHub Actions" } },
            idle("coderabbitai"),
          ],
        },
      },
      // A workflow that has been queued and has made no job yet.
      [CI("h3").runs]: { body: { check_runs: [] } },
      [CI("h3").statuses]: { body: { statuses: [] } },
      [CI("h3").suites]: {
        body: { check_suites: [{ id: 5, status: "queued", conclusion: null, latest_check_runs_count: 0, app: { slug: "github-actions", name: "GitHub Actions" } }, idle("vercel")] },
      },
      // A workflow file that could not start: no job, and the suite says it failed.
      [CI("h4").runs]: { body: { check_runs: [] } },
      [CI("h4").statuses]: { body: { statuses: [] } },
      [CI("h4").suites]: {
        body: { check_suites: [{ id: 6, status: "completed", conclusion: "startup_failure", latest_check_runs_count: 0, app: { slug: "github-actions", name: "GitHub Actions" } }] },
      },
      // Only the suites nobody uses: nothing has reported.
      [CI("h5").runs]: { body: { check_runs: [] } },
      [CI("h5").statuses]: { body: { statuses: [] } },
      [CI("h5").suites]: { body: { check_suites: [idle("vercel"), idle("sentry")] } },
    });
    expect(await github.ci("court-vision/backend", "h2")).toMatchObject({ total: 2, pending: ["GitHub Actions (more jobs to come)"], failed: [] });
    expect(await github.ci("court-vision/backend", "h3")).toMatchObject({ total: 1, pending: ["GitHub Actions (more jobs to come)"], failed: [] });
    expect(await github.ci("court-vision/backend", "h4")).toMatchObject({
      total: 1,
      pending: [],
      failed: ["GitHub Actions (startup_failure)"],
      failedRuns: [{ name: "GitHub Actions (startup_failure)", id: null, again: "no" }],
    });
    expect(await github.ci("court-vision/backend", "h5")).toMatchObject({ total: 0, pending: [], failed: [] });
  });

  test("lists reviews, commenters and a commit's deployments with their newest status", async () => {
    const { github } = stub({
      [`GET ${R}/pulls/226/reviews?per_page=100&page=1`]: {
        body: [
          { user: { login: "coderabbitai[bot]" }, state: "COMMENTED", submitted_at: "2026-12-14T07:01:00Z" },
          { user: { login: "jlkendrick" }, state: "PENDING" },
          { user: null, state: "APPROVED" },
          { user: { login: "maya" }, state: "COMMENTED", submitted_at: "2026-12-14T07:02:00Z", commit_id: "c1", author_association: "MEMBER", body: "## The second reader\r\n\r\n**Verdict:** fix first\r\n\r\nWhy." },
        ],
      },
      [`GET ${R}/collaborators/maya/permission`]: { body: { permission: "write" } },
      [`GET ${R}/issues/226/comments?per_page=100&page=1`]: { body: [{ user: { login: "a" } }, { user: { login: "a" } }, { user: null }, { user: { login: "b" } }] },
      [`GET ${R}/issues/226/reactions?per_page=100&page=1`]: {
        body: [{ user: { login: "reviewer-a[bot]", type: "User" }, content: "eyes", created_at: "2026-12-14T07:00:10Z" }, { user: null, content: "+1" }],
      },
      [`GET ${R}/deployments?sha=m1&per_page=100&page=1`]: {
        body: [{ id: 7, environment: "court-vision / production", created_at: "2026-12-14T07:03:40Z" }, { id: 8, environment: "Preview" }],
      },
      [`GET ${R}/deployments/7/statuses?per_page=1`]: { body: [{ state: "success", created_at: "2026-12-14T07:05:20Z" }] },
      [`GET ${R}/deployments/8/statuses?per_page=1`]: { body: [] },
    });
    expect(await github.reviews("court-vision/backend", 226)).toEqual([
      { login: "coderabbitai[bot]", state: "COMMENTED", at: "2026-12-14T07:01:00Z", sha: null, signed: null },
      { login: "maya", state: "COMMENTED", at: "2026-12-14T07:02:00Z", sha: "c1", signed: { name: "The second reader", clear: false } },
    ]);
    expect(await github.reactions("court-vision/backend", 226)).toEqual([{ login: "reviewer-a[bot]", content: "eyes", at: "2026-12-14T07:00:10Z" }]);
    expect(await github.commenters("court-vision/backend", 226)).toEqual(["a", "b"]);
    expect(await github.deployments("court-vision/backend", "m1")).toEqual([
      { environment: "court-vision / production", state: "success", at: "2026-12-14T07:03:40Z", saidAt: "2026-12-14T07:05:20Z" },
      { environment: "Preview", state: "pending", at: undefined, saidAt: undefined },
    ]);
  });

  test("takes a signed review only from someone who can write to the repository", async () => {
    const signed = (login: string, author_association?: string) => ({ user: { login }, state: "COMMENTED", author_association, body: "## The second reader\n\n**Verdict:** clear" });
    const reviews = `GET ${R}/pulls/226/reviews?per_page=100&page=1`;
    const { github, calls } = stub({
      [reviews]: { body: [signed("stranger", "NONE"), signed("helper", "CONTRIBUTOR"), signed("nobody"), signed("reader", "MEMBER"), signed("gone", "COLLABORATOR"), signed("maya", "MEMBER"), signed("maya", "MEMBER"), signed("pat", "OWNER")] },
      [`GET ${R}/collaborators/reader/permission`]: { body: { permission: "read" } },
      [`GET ${R}/collaborators/maya/permission`]: { body: { permission: "write" } },
      [`GET ${R}/collaborators/pat/permission`]: { body: { permission: "admin" } },
    });
    const list = await github.reviews("court-vision/backend", 226);
    expect(list).toHaveLength(8);
    expect(list.filter((review) => review.signed).map((review) => review.login)).toEqual(["maya", "maya", "pat"]);
    expect(calls).toHaveLength(5); // the list, and each of the four it could be from, once

    // Whether the sender can write is not guessed when GitHub does not say.
    const refused = stub({ [reviews]: { body: [signed("maya", "MEMBER")] }, [`GET ${R}/collaborators/maya/permission`]: { status: 403, body: { message: "Resource not accessible" } } });
    expect(refused.github.reviews("court-vision/backend", 226)).rejects.toThrow(/403 .*collaborators\/maya\/permission: Resource not accessible/);
  });

  test("lists a pull request's commits, and what the apps that are not CI said of one", async () => {
    const run = (slug: string, status: string, conclusion: string | null, title: string | null) => ({ status, conclusion, app: { slug }, output: { title } });
    const { github } = stub({
      [`GET ${R}/pulls/226/commits?per_page=100&page=1`]: { body: [{ sha: "c1" }, { sha: "c2" }] },
      [`GET ${R}/commits/c1/check-runs?filter=latest&per_page=100&page=1`]: {
        body: {
          check_runs: [
            { ...run("reviewer-a", "completed", "neutral", "Review limit reached"), pull_requests: [{ number: 226 }, { number: 230 }] },
            run("reviewer-b", "completed", "success", ""),
            run("reviewer-c", "in_progress", null, "Reviewing"),
            run("github-actions", "completed", "success", "build"),
            { status: "completed", conclusion: "success", app: null },
          ],
        },
      },
    });
    expect(await github.commits("court-vision/backend", 226)).toEqual(["c1", "c2"]);
    expect(await github.appRuns("court-vision/backend", "c1")).toEqual([
      { app: "reviewer-a", conclusion: "neutral", title: "Review limit reached", prs: [226, 230] },
      { app: "reviewer-b", conclusion: "success", title: null, prs: [] },
    ]);
  });

  test("reads every page of a long list", async () => {
    const page = (n: number, size: number) => ({ body: Array.from({ length: size }, (_, i) => ({ user: { login: `u${n}-${i}` } })) });
    const { github, calls } = stub({
      [`GET ${R}/issues/226/comments?per_page=100&page=1`]: page(1, 100),
      [`GET ${R}/issues/226/comments?per_page=100&page=2`]: page(2, 100),
      [`GET ${R}/issues/226/comments?per_page=100&page=3`]: page(3, 4),
    });
    expect(await github.commenters("court-vision/backend", 226)).toHaveLength(204);
    expect(calls).toHaveLength(3);
  });

  test("reads every page of review threads, with who opened each", async () => {
    const at = "2026-12-14T07:01:00Z";
    const by = (login: string) => ({ nodes: [{ createdAt: at, author: { login } }] });
    const { github, calls } = stub({
      "POST /graphql": (call) => {
        const cursor = (call.body as { variables: { cursor: string | null } }).variables.cursor;
        const threads =
          cursor === null
            ? { nodes: [{ isResolved: true, comments: by("coderabbitai") }, { isResolved: false, comments: by("jlkendrick") }], pageInfo: { hasNextPage: true, endCursor: "c1" } }
            : { nodes: [{ isResolved: false, comments: { nodes: [{ author: null }] } }], pageInfo: { hasNextPage: false, endCursor: null } };
        return { body: { data: { repository: { pullRequest: { reviewThreads: threads } } } } };
      },
    });
    expect(await github.threads("court-vision/backend", 226)).toEqual([
      { by: "coderabbitai", resolved: true, at },
      { by: "jlkendrick", resolved: false, at },
      { by: null, resolved: false }, // the account was deleted
    ]);
    expect(calls).toHaveLength(2);
    expect((calls[0].body as { variables: unknown }).variables).toEqual({ owner: "court-vision", name: "backend", number: 226, cursor: null });
  });

  test("a list longer than it reads is an error, never a shorter list", async () => {
    // Ten full pages, and the tenth says nothing about an eleventh.
    const full = { body: Array.from({ length: 100 }, () => ({ user: { login: "someone" }, state: "COMMENTED" })) };
    const { github, calls } = stub(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`GET ${R}/pulls/226/reviews?per_page=100&page=${i + 1}`, full])));
    await expect(github.reviews("court-vision/backend", 226)).rejects.toThrow(GitHubError);
    await expect(github.reviews("court-vision/backend", 226)).rejects.toThrow(/more than 1000 entries/);
    expect(calls).toHaveLength(20); // ten pages each time, and no eleventh
  });

  test("review threads beyond what it reads are an error, never a smaller count", async () => {
    // Every page read is resolved, and GitHub says there are more: the open ones could be there.
    const { github, calls } = stub({
      "POST /graphql": () => ({
        body: { data: { repository: { pullRequest: { reviewThreads: { nodes: [{ isResolved: true }], pageInfo: { hasNextPage: true, endCursor: "next" } } } } } },
      }),
    });
    await expect(github.threads("court-vision/backend", 226)).rejects.toThrow(/more than 1000 review threads/);
    expect(calls).toHaveLength(10);
  });

  test("GraphQL is asked where it lives: beside REST on GitHub Enterprise Server", async () => {
    expect(graphqlUrl("https://api.github.com")).toBe("https://api.github.com/graphql");
    expect(graphqlUrl("https://api.court.ghe.com/")).toBe("https://api.court.ghe.com/graphql");
    expect(graphqlUrl("https://github.example.com/api/v3")).toBe("https://github.example.com/api/graphql");
    expect(graphqlUrl("https://github.example.com/api/v3/")).toBe("https://github.example.com/api/graphql");

    const none = { nodes: [{ isResolved: false }], pageInfo: { hasNextPage: false, endCursor: null } };
    const { github, calls } = stub(
      {
        "POST /api/graphql": { body: { data: { repository: { pullRequest: { reviewThreads: none } } } } },
        "GET /api/v3/repos/court-vision/backend/pulls/226/reviews?per_page=100&page=1": { body: [] },
      },
      "https://github.example.com/api/v3",
    );
    expect(await github.threads("court-vision/backend", 226)).toEqual([{ by: null, resolved: false }]);
    expect(await github.reviews("court-vision/backend", 226)).toEqual([]);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      "POST /api/graphql",
      "GET /api/v3/repos/court-vision/backend/pulls/226/reviews?per_page=100&page=1",
    ]);
    expect(calls[0].auth).toBe("Bearer a-token");
  });

  test("merges with the head commit it read, and reports a refusal as GitHub's own words", async () => {
    const { github, calls } = stub({
      [`PUT ${R}/pulls/226/merge`]: { body: { sha: "m1", merged: true, message: "Pull Request successfully merged" } },
      [`PUT ${R}/pulls/227/merge`]: { status: 405, body: { message: "Pull Request is not mergeable" } },
      [`PUT ${R}/pulls/228/merge`]: { status: 409, body: { message: "Head branch was modified. Review and try the merge again." } },
    });
    expect(await github.merge("court-vision/backend", 226, { sha: "h1", method: "merge" })).toEqual({ ok: true, sha: "m1" });
    expect(calls[0].body).toEqual({ sha: "h1", merge_method: "merge" });
    expect(await github.merge("court-vision/backend", 227, { sha: "h1", method: "squash" })).toEqual({ ok: false, message: "Pull Request is not mergeable" });
    expect(await github.merge("court-vision/backend", 228, { sha: "h1", method: "merge" })).toMatchObject({ ok: false });
    expect(calls).toHaveLength(3); // a plain refusal is not tried again
  });

  test("a merge refused because the base branch had just moved is tried once more", async () => {
    const moved = { status: 405, body: { message: "Base branch was modified. Review and try the merge again." } };
    let tries = 0;
    const { github, calls } = stub({
      [`PUT ${R}/pulls/226/merge`]: () => ((tries += 1) === 1 ? moved : { body: { sha: "m1", merged: true } }),
      [`PUT ${R}/pulls/227/merge`]: moved,
    });
    expect(await github.merge("court-vision/backend", 226, { sha: "h1", method: "merge" })).toEqual({ ok: true, sha: "m1" });
    expect(calls).toHaveLength(2);
    // Still refused the second time: that is the answer, and there is no third try.
    expect(await github.merge("court-vision/backend", 227, { sha: "h1", method: "merge" })).toEqual({ ok: false, message: moved.body.message });
    expect(calls).toHaveLength(4);
  });

  test("a job is run again by its number, and a refusal comes back with GitHub's words", async () => {
    const { github, calls } = stub({
      [`POST ${R}/actions/jobs/7/rerun`]: { status: 201, body: {} },
      [`POST ${R}/actions/jobs/8/rerun`]: { status: 403, body: { message: "The workflow run containing this job is already running" } },
      [`POST ${R}/actions/jobs/9/rerun`]: { status: 502, body: {} },
    });
    expect(await github.runAgain("court-vision/backend", 7)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(await github.runAgain("court-vision/backend", 8)).toEqual({ ok: false, message: "The workflow run containing this job is already running" });
    await expect(github.runAgain("court-vision/backend", 9)).rejects.toThrow(GitHubError);
  });

  test("a failure on GitHub's side, a bad token or no network is an error, not an answer", async () => {
    const { github } = stub({
      [`GET ${R}/pulls/226`]: { status: 401, body: { message: "Bad credentials" } },
      [`PUT ${R}/pulls/226/merge`]: { status: 502, body: {} },
      "POST /graphql": { body: { errors: [{ message: "Could not resolve to a Repository" }], data: { repository: null } } },
    });
    await expect(github.pull("court-vision/backend", 226)).rejects.toThrow(/401.*Bad credentials/);
    await expect(github.merge("court-vision/backend", 226, { sha: "h", method: "merge" })).rejects.toThrow(GitHubError);
    await expect(github.threads("court-vision/backend", 226)).rejects.toThrow(/Could not resolve/);
    const offline = githubClient("t", {
      fetchImpl: (async () => {
        throw new Error("getaddrinfo ENOTFOUND");
      }) as unknown as typeof fetch,
    });
    await expect(offline.pull("court-vision/backend", 226)).rejects.toThrow(/could not be reached/);
  });
});

describe("reading what has not changed", () => {
  const reactions = `GET ${R}/issues/226/reactions?per_page=100&page=1`;
  const eyes = { user: { login: "reviewer-a[bot]" }, content: "eyes", created_at: "2026-12-29T20:00:00Z" };
  /** GitHub at one address: it answers 304 to who has the mark of what it says now. */
  const marked = (now: { mark: string; body: unknown }) => (call: Call) =>
    call.mark === now.mark ? { status: 304, body: null } : { body: now.body, headers: { etag: now.mark } };

  test("sends GitHub's mark along, and takes a 304 for what was said under it", async () => {
    const now = { mark: 'W/"a"', body: [eyes] as unknown[] };
    const { github, calls } = stub({ [reactions]: marked(now) });
    const first = await github.reactions("court-vision/backend", 226);
    expect(await github.reactions("court-vision/backend", 226)).toEqual(first);
    expect(first).toHaveLength(1);
    Object.assign(now, { mark: 'W/"b"', body: [eyes, { ...eyes, content: "+1" }] });
    expect(await github.reactions("court-vision/backend", 226)).toHaveLength(2);
    expect(await github.reactions("court-vision/backend", 226)).toHaveLength(2);
    // It is asked every time, so what is new is never missed.
    expect(calls.map((call) => call.mark)).toEqual([null, 'W/"a"', 'W/"a"', 'W/"b"']);
  });

  test("the client of the next request goes on with what the one before it knew", async () => {
    const memory = new GitHubMemory();
    const at = { [reactions]: marked({ mark: '"a"', body: [eyes] }) };
    await stub(at, undefined, memory).github.reactions("court-vision/backend", 226);
    const { github, calls } = stub(at, undefined, memory);
    expect(await github.reactions("court-vision/backend", 226)).toHaveLength(1);
    expect(calls[0].mark).toBe('"a"');
  });

  test("a pull request that was read is known again, and one that is gone is gone", async () => {
    let gone = false;
    const pull = marked({ mark: '"a"', body: { state: "open", head: { sha: "h1" }, title: "Add the route" } });
    const { github } = stub({ [`GET ${R}/pulls/226`]: (call) => (gone ? { status: 404, body: { message: "Not Found" } } : pull(call)) });
    const first = await github.pull("court-vision/backend", 226);
    expect(await github.pull("court-vision/backend", 226)).toEqual(first);
    gone = true;
    expect(await github.pull("court-vision/backend", 226)).toBeNull();
  });

  test("two who read the same address for different things each get theirs", async () => {
    const runs = { check_runs: [{ id: 3, name: "Review", status: "completed", conclusion: "failure", app: { slug: "reviewer-a" }, output: { title: "Two problems" }, pull_requests: [{ number: 226 }] }] };
    const { github } = stub({
      [`GET ${R}/commits/h1/check-runs?filter=latest&per_page=100&page=1`]: marked({ mark: '"a"', body: runs }),
      [`GET ${R}/commits/h1/status?per_page=100&page=1`]: { body: { statuses: [] } },
      [`GET ${R}/commits/h1/check-suites?per_page=100&page=1`]: { body: { check_suites: [] } },
    });
    for (let read = 0; read < 2; read += 1) {
      expect((await github.ci("court-vision/backend", "h1")).failed).toEqual(["Review"]);
      expect(await github.appRuns("court-vision/backend", "h1")).toEqual([{ app: "reviewer-a", conclusion: "failure", title: "Two problems", prs: [226] }]);
    }
  });

  test("another token, or another GitHub, starts with nothing", () => {
    const first = sharedMemory("a-token");
    expect(sharedMemory("a-token")).toBe(first);
    expect(sharedMemory("b-token")).not.toBe(first);
  });

  test("what was read longest ago makes room, and an answer with no mark is not kept", () => {
    const memory = new GitHubMemory(2);
    memory.keep("a", '"1"', "a");
    memory.keep("b", '"1"', "b");
    memory.keep("a", '"1"', "a");
    memory.keep("c", '"1"', "c");
    expect(["a", "b", "c"].map((address) => memory.at(address)?.said)).toEqual(["a", undefined, "c"]);
    memory.keep("a", null, "newer");
    expect(memory.at("a")).toBeUndefined();
  });
});

describe("GitHub's limit on requests", () => {
  const PULL = `GET ${R}/pulls/226`;
  const words = "API rate limit exceeded for user ID 1. If you reach out to GitHub Support for help, please include the request ID.";
  const seconds = (fromNow: number) => String(Math.floor(Date.now() / 1_000) + fromNow);
  const quiet = spyOn(console, "warn").mockImplementation(() => undefined);
  afterEach(() => quiet.mockClear());
  const limitOf = async (read: Promise<unknown>): Promise<GitHubLimit> => {
    const error = await read.then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(GitHubLimit);
    return error as GitHubLimit;
  };

  test("once it is used up nothing more is sent until the time GitHub gives", async () => {
    const memory = new GitHubMemory();
    const reset = seconds(1_200);
    const used = { status: 403, body: { message: words }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } };
    const { github, calls } = stub({ [PULL]: used, [`PUT ${R}/pulls/226/merge`]: used }, undefined, memory);
    const error = await limitOf(github.pull("court-vision/backend", 226));
    expect(error.passes).toBe(true);
    // A little later than it says, since two clocks are never quite the same.
    expect(error.until! / 1_000 - Number(reset)).toBe(5);
    expect(error.message).toBe(`GitHub takes no more requests until ${new Date(error.until!).toISOString()}: its limit is used up`);

    // Neither this client nor the one of the next request asks again, and a merge is not refused but not made.
    expect((await limitOf(github.merge("court-vision/backend", 226, { sha: "h1", method: "merge" }))).until).toBe(error.until);
    await limitOf(stub({ [PULL]: used }, undefined, memory).github.pull("court-vision/backend", 226));
    expect(calls).toHaveLength(1);
    expect(quiet).toHaveBeenCalledTimes(1);

    const clock = spyOn(Date, "now").mockReturnValue(error.until! + 1);
    await limitOf(github.merge("court-vision/backend", 226, { sha: "h1", method: "merge" }));
    clock.mockRestore();
    expect(calls).toHaveLength(2);
  });

  test("too many at once is a limit too, with a number of seconds or with none", async () => {
    const wait = await limitOf(stub({ [PULL]: { status: 429, body: {}, headers: { "retry-after": "30" } } }).github.pull("court-vision/backend", 226));
    expect((wait.until! - Date.now()) / 1_000).toBeCloseTo(35, 0);
    const { github, calls } = stub({ [PULL]: { status: 403, body: { message: "You have exceeded a secondary rate limit." }, headers: { "x-ratelimit-remaining": "4000", "x-ratelimit-reset": seconds(900) } } });
    expect((await limitOf(github.pull("court-vision/backend", 226))).until).toBeNull();
    await limitOf(github.pull("court-vision/backend", 226));
    expect(calls).toHaveLength(1);
  });

  test("of two limits the one that lasts longer holds, in one answer or in two that crossed", async () => {
    const hour = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": seconds(3_600) };
    const both = await limitOf(stub({ [PULL]: { status: 403, body: {}, headers: { "retry-after": "30", ...hour } } }).github.pull("court-vision/backend", 226));
    expect((both.until! - Date.now()) / 1_000).toBeCloseTo(3_605, -1);

    const { github } = stub({
      [PULL]: { status: 403, body: { message: words }, headers: hour },
      [`GET ${R}/pulls/227`]: { status: 429, body: {}, headers: { "retry-after": "30" } },
      [`GET ${R}/pulls/228`]: { status: 429, body: {} },
    });
    const [first, ...later] = await Promise.all([226, 227, 228].map((pr) => limitOf(github.pull("court-vision/backend", pr))));
    expect(later.map((one) => one.until)).toEqual([first.until, first.until]);
    expect((await limitOf(github.pull("court-vision/backend", 227))).until).toBe(first.until);
  });

  test("GraphQL has a limit of its own, and says so in an answer that is otherwise fine", async () => {
    const { github, calls } = stub({
      "POST /graphql": { body: { errors: [{ type: "RATE_LIMITED", message: words }] }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": seconds(600) } },
      [PULL]: { body: { state: "open", head: { sha: "h1" } } },
    });
    expect((await limitOf(github.threads("court-vision/backend", 226))).until).toBeGreaterThan(Date.now());
    await limitOf(github.threads("court-vision/backend", 226));
    expect(await github.pull("court-vision/backend", 226)).toMatchObject({ headSha: "h1" });
    expect(calls).toHaveLength(2);
  });

  test("another refusal is no limit: it does not pass, and GitHub is still asked", async () => {
    const { github, calls } = stub({ [PULL]: { status: 403, body: { message: "Resource not accessible" }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": seconds(600) } } });
    for (let read = 0; read < 2; read += 1) {
      const error = await github.pull("court-vision/backend", 226).then(() => null, (reason: GitHubError) => reason);
      expect(error).not.toBeInstanceOf(GitHubLimit);
      expect(error).toMatchObject({ passes: false });
    }
    expect(calls).toHaveLength(2);
  });

  test("GraphQL fails with a 200: that passes unless GitHub says what it has against the request", async () => {
    const threads = (body: unknown) => stub({ "POST /graphql": { body } }).github.threads("court-vision/backend", 226).then(() => null, (reason: GitHubError) => reason);
    expect(await threads(null)).toMatchObject({ passes: true });
    expect(await threads({ data: null, errors: [{ message: "Something went wrong while executing your query." }] })).toMatchObject({ passes: true });
    expect(await threads({ data: { repository: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] })).toMatchObject({ passes: false });
  });

  test("a failure of GitHub's own passes, and so does an answer that breaks off on the way", async () => {
    const { github } = stub({ [PULL]: { status: 502, body: {} } });
    await expect(github.pull("court-vision/backend", 226)).rejects.toMatchObject({ passes: true });
    const breaking = (async () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode('{"state":')),
          pull: (controller) => controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
        }),
      )) as unknown as typeof fetch;
    const error = await githubClient("a-token", { fetchImpl: breaking }).pull("court-vision/backend", 226).then(() => null, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(GitHubError);
    expect(error).toMatchObject({ passes: true, message: "GitHub could not be reached: The operation was aborted due to timeout" });
  });
});
