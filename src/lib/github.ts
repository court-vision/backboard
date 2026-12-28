import type { CiFacts, Deployment, FailedRun, Review } from "./checks";
import type { CiCheck, PullAbout, Reaction, Thread } from "./facts";
import { signedAs, type AppRun } from "./reviews";

/**
 * What the merge chain asks of GitHub: the facts its checks are answered
 * from, and the two things Backboard does there: merging a pull request, and
 * having a check run again.
 * The chain is written against this interface, so tests hand it a stand-in.
 */

export type Pull = {
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  /** false when it conflicts with its base. null while GitHub is still working it out. */
  mergeable: boolean | null;
  headSha: string;
  mergeSha: string | null;
  /** The pull request's own title. */
  title: string;
  /** The pull request's description, as the markdown its author wrote. Empty when it has none. */
  body: string;
  /** Its size, its branch, who opened it and when. */
  about: PullAbout;
  /** The logins and teams asked for a review that have not given one. GitHub drops a name once it reviews. */
  asked: string[];
  /** Those of them that are bots. */
  askedBots: string[];
};

export type MergeResult = { ok: true; sha: string } | { ok: false; message: string };
export type RunAgainResult = { ok: true } | { ok: false; message: string };

export interface GitHub {
  /** null when there is no such pull request, or the token cannot see it. */
  pull(repo: string, pr: number): Promise<Pull | null>;
  ci(repo: string, sha: string): Promise<CiFacts>;
  /** Every submitted review, oldest first. */
  reviews(repo: string, pr: number): Promise<Review[]>;
  /** The logins that commented on the pull request's conversation. */
  commenters(repo: string, pr: number): Promise<string[]>;
  /** The emoji on the pull request itself, not on its comments. */
  reactions(repo: string, pr: number): Promise<Reaction[]>;
  /** The commits of the pull request, oldest first. */
  commits(repo: string, pr: number): Promise<string[]>;
  /** The finished check runs of a commit that are an app's own and not of GitHub Actions. */
  appRuns(repo: string, sha: string): Promise<AppRun[]>;
  /** Every review thread, with who opened it and whether it is resolved. */
  threads(repo: string, pr: number): Promise<Thread[]>;
  /** The deployments recorded for a commit, each with its newest status. */
  deployments(repo: string, sha: string): Promise<Deployment[]>;
  merge(repo: string, pr: number, input: { sha: string; method: string }): Promise<MergeResult>;
  /** Has a job of GitHub Actions run again, and the jobs that need it. `id` is its check run's. */
  runAgain(repo: string, id: number): Promise<RunAgainResult>;
}

/** GitHub could not be read: the network, a bad token, or its own failure. */
export class GitHubError extends Error {}

type Env = Record<string, string | undefined>;

/** The token the chain reads and merges with. Without one the chain is shown but cannot run. */
export function githubToken(env: Env = process.env): string | null {
  return env.BACKBOARD_GITHUB_TOKEN?.trim() || null;
}

const PAGE = 100;
const MAX_PAGES = 10;
const TIMEOUT_MS = 8_000;

const PASSED = new Set(["success", "neutral", "skipped"]);
/** What a review says its sender is to the repository, for all who might be able to write to it. */
const INSIDERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

// A suite that ended this way without a single check run never got as far as running one.
const SUITE_FAILED = new Set(["failure", "startup_failure", "timed_out"]);
// How long to wait before the one second try of a merge GitHub refused because the base branch had just moved.
const BASE_MOVED_WAIT_MS = 2_000;

type CheckRun = {
  id?: number;
  name: string;
  status: string;
  started_at?: string | null;
  conclusion: string | null;
  html_url?: string | null;
  details_url?: string | null;
  check_suite?: { id?: number } | null;
  app?: { slug?: string } | null;
  output?: { title?: string | null } | null;
  /** The open ones it is about, by its commit or its branch. */
  pull_requests?: { number: number }[] | null;
};
type CheckSuite = {
  id: number;
  status: string | null;
  conclusion: string | null;
  latest_check_runs_count?: number;
  app?: { slug?: string; name?: string } | null;
};
type Status = { context: string; state: string; target_url?: string | null };

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
/** A check names its own page, and any app can write one. Only a plain https address is kept. */
const link = (...values: unknown[]): string | null => {
  for (const value of values) if (typeof value === "string" && /^https:\/\/[^\s]+$/i.test(value)) return value;
  return null;
};

/**
 * Where GraphQL is, given where REST is. On github.com and GHE.com it is
 * under the same address. GitHub Enterprise Server serves REST at
 * /api/v3 and GraphQL beside it, at /api/graphql.
 */
export function graphqlUrl(api: string): string {
  const base = api.replace(/\/+$/, "");
  return /\/api\/v3$/i.test(base) ? base.replace(/\/v3$/i, "/graphql") : `${base}/graphql`;
}

/** The GitHub REST and GraphQL client the running app uses. */
export function githubClient(
  token: string,
  options: { api?: string; fetchImpl?: typeof fetch; baseMovedWaitMs?: number } = {},
): GitHub {
  const api = (options.api ?? "https://api.github.com").replace(/\/+$/, "");
  const graphql = graphqlUrl(api);
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseMovedWaitMs = options.baseMovedWaitMs ?? BASE_MOVED_WAIT_MS;

  /** `path` is a REST path under `api`, or a whole address. */
  async function send(path: string, init: { method?: string; body?: unknown } = {}): Promise<Response> {
    try {
      return await fetchImpl(path.startsWith("/") ? `${api}${path}` : path, {
        method: init.method ?? "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "backboard",
          "x-github-api-version": "2022-11-28",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new GitHubError(`GitHub could not be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function message(response: Response): Promise<string> {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    return typeof body?.message === "string" && body.message ? body.message : `HTTP ${response.status}`;
  }

  async function get<T>(path: string): Promise<T> {
    const response = await send(path);
    if (!response.ok) throw new GitHubError(`GitHub answered ${response.status} for ${path}: ${await message(response)}`);
    return (await response.json()) as T;
  }

  /** Every page of a list. `pick` takes the list out of an answer that wraps it. */
  async function all<T>(path: string, pick: (body: unknown) => T[] = (body) => body as T[]): Promise<T[]> {
    const out: T[] = [];
    const joiner = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = pick(await get<unknown>(`${path}${joiner}per_page=${PAGE}&page=${page}`));
      out.push(...items);
      if (items.length < PAGE) return out;
    }
    // A list cut short could hide a failed check or a missing review, so it is not an answer.
    throw new GitHubError(`GitHub has more than ${MAX_PAGES * PAGE} entries for ${path}, more than Backboard reads`);
  }

  const repoPath = (repo: string) => `/repos/${repo.split("/").map(encodeURIComponent).join("/")}`;

  /** Whether somebody can write to a repository. GitHub answers "write" for its Maintain role too, and "read" for Triage. */
  async function canWrite(repo: string, login: string): Promise<boolean> {
    const path = `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission`;
    const response = await send(path);
    if (response.status === 404) return false;
    if (!response.ok) throw new GitHubError(`GitHub answered ${response.status} for ${path}: ${await message(response)}`);
    const { permission } = (await response.json()) as { permission?: string };
    return permission === "admin" || permission === "write";
  }

  return {
    async pull(repo, pr) {
      const response = await send(`${repoPath(repo)}/pulls/${pr}`);
      if (response.status === 404) return null;
      if (!response.ok) throw new GitHubError(`GitHub answered ${response.status} for ${repo}#${pr}: ${await message(response)}`);
      const body = (await response.json()) as {
        state: string;
        merged?: boolean;
        draft?: boolean;
        mergeable?: boolean | null;
        head: { sha: string; ref?: string };
        merge_commit_sha?: string | null;
        title?: string | null;
        body?: string | null;
        user?: { login?: string } | null;
        base?: { ref?: string } | null;
        created_at?: string | null;
        merged_at?: string | null;
        additions?: number;
        deletions?: number;
        changed_files?: number;
        commits?: number;
        requested_reviewers?: { login?: string; type?: string }[] | null;
        requested_teams?: { name?: string }[] | null;
      };
      const merged = body.merged === true;
      return {
        state: body.state === "open" ? "open" : "closed",
        merged,
        draft: body.draft === true,
        mergeable: body.mergeable ?? null,
        headSha: body.head.sha,
        // Before a merge this field holds a trial merge commit, which is not the one that lands.
        mergeSha: merged ? (body.merge_commit_sha ?? null) : null,
        title: typeof body.title === "string" ? body.title : "",
        body: typeof body.body === "string" ? body.body : "",
        about: {
          author: text(body.user?.login),
          branch: text(body.head.ref),
          base: text(body.base?.ref),
          openedAt: text(body.created_at),
          mergedAt: text(body.merged_at),
          additions: count(body.additions),
          deletions: count(body.deletions),
          files: count(body.changed_files),
          commits: count(body.commits),
        },
        asked: [...(body.requested_reviewers ?? []).map((user) => text(user.login)), ...(body.requested_teams ?? []).map((team) => text(team.name))].filter(
          (name) => name !== null,
        ),
        askedBots: (body.requested_reviewers ?? [])
          .filter((user) => user.type === "Bot")
          .map((user) => text(user.login))
          .filter((name) => name !== null),
      };
    },

    async ci(repo, sha) {
      const ref = encodeURIComponent(sha);
      const [runs, combined, suites] = await Promise.all([
        all<CheckRun>(`${repoPath(repo)}/commits/${ref}/check-runs?filter=latest`, (body) => (body as { check_runs: CheckRun[] }).check_runs),
        all<Status>(`${repoPath(repo)}/commits/${ref}/status`, (body) => (body as { statuses: Status[] }).statuses),
        all<CheckSuite>(`${repoPath(repo)}/commits/${ref}/check-suites`, (body) => (body as { check_suites: CheckSuite[] }).check_suites),
      ]);
      const checks: CiCheck[] = [];
      const failedRuns: FailedRun[] = [];
      const running = new Set<number>(); // suites with a check run that has not finished
      const unfinished = new Set(suites.filter((suite) => suite.status !== "completed").map((suite) => suite.id));
      const busyApps = new Set<string>();
      for (const run of runs) {
        const url = link(run.html_url, run.details_url);
        if (run.status !== "completed") {
          checks.push({ name: run.name, state: "running", url });
          if (run.check_suite?.id !== undefined) running.add(run.check_suite.id);
          if (run.app?.slug && run.app.slug !== "github-actions") busyApps.add(run.app.slug);
        } else if (!PASSED.has(run.conclusion ?? "")) {
          checks.push({ name: run.name, state: "failed", url });
          // GitHub runs a job again only once all of its workflow has finished.
          const again = run.app?.slug !== "github-actions" ? "no" : unfinished.has(run.check_suite?.id ?? 0) ? "busy" : "yes";
          failedRuns.push({ name: run.name, id: run.id ?? null, startedAt: run.started_at ?? null, again });
        } else {
          // "neutral" lets a merge through like "skipped", and says no more than it: a review bot at its limit ends its check this way.
          checks.push({ name: run.name, state: run.conclusion === "success" ? "passed" : "skipped", url });
        }
      }
      for (const status of combined) {
        const state = status.state === "pending" ? "running" : status.state === "success" ? "passed" : "failed";
        checks.push({ name: status.context, state, url: link(status.target_url) });
        if (state === "failed") failedRuns.push({ name: status.context, id: null, startedAt: null, again: "no" });
      }
      // A workflow makes a job's check run only when the job's turn comes, so for a moment every run
      // there is can have passed while more are still to come. The suite knows: it is not completed.
      for (const suite of suites) {
        const ran = suite.latest_check_runs_count ?? 0;
        const app = suite.app?.name || suite.app?.slug || "a check suite";
        if (suite.status !== "completed") {
          // GitHub opens an empty suite on every commit for every installed app, and most never use it.
          // Only a suite that has begun counts, or one of GitHub Actions, which exists only when a workflow runs.
          const begun = ran > 0 || suite.app?.slug === "github-actions";
          if (begun && !running.has(suite.id)) {
            checks.push({ name: `${app} (more jobs to come)`, state: "running", url: null });
          }
        } else if (ran === 0 && SUITE_FAILED.has(suite.conclusion ?? "")) {
          checks.push({ name: `${app} (${suite.conclusion})`, state: "failed", url: null });
          failedRuns.push({ name: `${app} (${suite.conclusion})`, id: null, startedAt: null, again: "no" });
        }
      }
      const named = (state: CiCheck["state"]) => checks.filter((check) => check.state === state).map((check) => check.name);
      return { total: checks.length, pending: named("running"), failed: named("failed"), checks, failedRuns, busyApps: [...busyApps] };
    },

    async reviews(repo, pr) {
      const list = await all<{ user: { login: string } | null; state: string; submitted_at?: string; commit_id?: string | null; body?: string | null; author_association?: string }>(
        `${repoPath(repo)}/pulls/${pr}/reviews`,
      );
      const found = list
        .filter((review) => review.user && review.state !== "PENDING")
        .map((review) => ({
          login: review.user!.login,
          state: review.state,
          at: review.submitted_at,
          sha: text(review.commit_id),
          signed: INSIDERS.has(review.author_association ?? "") ? signedAs(review.body ?? "") : null,
        }));
      // A member of the organization may only be able to read, so whether a sender can write is asked, once each.
      const senders = [...new Set(found.flatMap((review) => (review.signed ? [review.login] : [])))];
      const writers = new Map(await Promise.all(senders.map(async (login): Promise<[string, boolean]> => [login, await canWrite(repo, login)])));
      return found.map((review) => (writers.get(review.login) ? review : { ...review, signed: null }));
    },

    async commits(repo, pr) {
      return (await all<{ sha: string }>(`${repoPath(repo)}/pulls/${pr}/commits`)).map((commit) => commit.sha);
    },

    async appRuns(repo, sha) {
      const runs = await all<CheckRun>(`${repoPath(repo)}/commits/${encodeURIComponent(sha)}/check-runs?filter=latest`, (body) => (body as { check_runs: CheckRun[] }).check_runs);
      return runs.flatMap((run) =>
        run.status === "completed" && run.app?.slug && run.app.slug !== "github-actions"
          ? [{ app: run.app.slug, conclusion: run.conclusion ?? "", title: text(run.output?.title), prs: (run.pull_requests ?? []).map((pull) => pull.number) }]
          : [],
      );
    },

    async commenters(repo, pr) {
      const list = await all<{ user: { login: string } | null }>(`${repoPath(repo)}/issues/${pr}/comments`);
      return [...new Set(list.flatMap((comment) => (comment.user ? [comment.user.login] : [])))];
    },

    async reactions(repo, pr) {
      const list = await all<{ user: { login: string } | null; content: string; created_at: string }>(`${repoPath(repo)}/issues/${pr}/reactions`);
      return list.flatMap((one) => (one.user ? [{ login: one.user.login, content: one.content, at: one.created_at }] : []));
    },

    async threads(repo, pr) {
      // Whether a thread is resolved is only in GitHub's GraphQL API.
      const [owner, name] = repo.split("/");
      const found: Thread[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await send(graphql, {
          method: "POST",
          body: {
            query: `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
              repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                  reviewThreads(first: 100, after: $cursor) {
                    nodes { isResolved comments(first: 1) { nodes { createdAt author { login } } } }
                    pageInfo { hasNextPage endCursor }
                  }
                }
              }
            }`,
            variables: { owner, name, number: pr, cursor },
          },
        });
        if (!response.ok) throw new GitHubError(`GitHub answered ${response.status} for the review threads of ${repo}#${pr}: ${await message(response)}`);
        const body = (await response.json()) as {
          errors?: { message: string }[];
          data?: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  nodes: { isResolved: boolean; comments?: { nodes: { createdAt?: string; author: { login: string } | null }[] } }[];
                  pageInfo: { hasNextPage: boolean; endCursor: string | null };
                };
              } | null;
            } | null;
          };
        };
        const threads = body.data?.repository?.pullRequest?.reviewThreads;
        if (!threads) {
          throw new GitHubError(`GitHub could not list the review threads of ${repo}#${pr}: ${body.errors?.[0]?.message ?? "no data"}`);
        }
        // A thread belongs to whoever wrote its first comment. A deleted account has no login.
        found.push(
          ...threads.nodes.map((thread) => {
            const first = thread.comments?.nodes[0];
            return { by: first?.author?.login ?? null, resolved: thread.isResolved, at: first?.createdAt };
          }),
        );
        if (!threads.pageInfo.hasNextPage) return found;
        cursor = threads.pageInfo.endCursor;
      }
      // The threads not read could be open ones, so a list cut short is not an answer.
      throw new GitHubError(`${repo}#${pr} has more than ${MAX_PAGES * PAGE} review threads, more than Backboard reads`);
    },

    async deployments(repo, sha) {
      const list = await all<{ id: number; environment: string; created_at?: string }>(
        `${repoPath(repo)}/deployments?sha=${encodeURIComponent(sha)}`,
      );
      return Promise.all(
        list.map(async (deployment) => {
          // Statuses come newest first, so the first one is where the deployment stands.
          const [newest] = await get<{ state: string; created_at?: string }[]>(`${repoPath(repo)}/deployments/${deployment.id}/statuses?per_page=1`);
          return { environment: deployment.environment, state: newest?.state ?? "pending", at: deployment.created_at, saidAt: newest?.created_at };
        }),
      );
    },

    async merge(repo, pr, input) {
      const once = async (): Promise<MergeResult & { status?: number }> => {
        const response = await send(`${repoPath(repo)}/pulls/${pr}/merge`, {
          method: "PUT",
          // `sha` makes GitHub refuse if the branch moved since its checks were read.
          body: { sha: input.sha, merge_method: input.method },
        });
        if (response.ok) {
          const body = (await response.json()) as { sha?: string; merged?: boolean; message?: string };
          if (body.merged && body.sha) return { ok: true, sha: body.sha };
          return { ok: false, message: body.message ?? "GitHub did not say why" };
        }
        // 405 not mergeable, 409 the head moved, 403 or 404 not allowed: all are GitHub saying no.
        if ([403, 404, 405, 409, 422].includes(response.status)) {
          return { ok: false, message: await message(response), status: response.status };
        }
        throw new GitHubError(`GitHub answered ${response.status} to the merge of ${repo}#${pr}: ${await message(response)}`);
      };
      let result = await once();
      // Two steps into the same branch can merge seconds apart. GitHub then refuses the second while it
      // takes in the first, and says to try again. One more try, a moment later, is that.
      if (!result.ok && result.status === 405 && /base branch was modified/i.test(result.message)) {
        await new Promise((resolve) => setTimeout(resolve, baseMovedWaitMs));
        result = await once();
      }
      return result.ok ? { ok: true, sha: result.sha } : { ok: false, message: result.message };
    },

    async runAgain(repo, id) {
      // A job of GitHub Actions and its check run have the same number.
      const response = await send(`${repoPath(repo)}/actions/jobs/${id}/rerun`, { method: "POST" });
      if (response.ok) return { ok: true };
      if ([403, 404, 409, 422].includes(response.status)) return { ok: false, message: await message(response) };
      throw new GitHubError(`GitHub answered ${response.status} to running job ${id} of ${repo} again: ${await message(response)}`);
    },
  };
}

/** The client for the running app, or null when no token is set. */
export function githubFromEnv(env: Env = process.env): GitHub | null {
  const token = githubToken(env);
  return token ? githubClient(token, { api: env.BACKBOARD_GITHUB_API?.trim() || undefined }) : null;
}
