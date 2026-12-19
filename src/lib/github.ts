import type { CiFacts, Deployment, Review } from "./checks";

/**
 * What the merge chain asks of GitHub: the facts its checks are answered
 * from, and the one thing Backboard does there, merging a pull request.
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
};

export type MergeResult = { ok: true; sha: string } | { ok: false; message: string };

export interface GitHub {
  /** null when there is no such pull request, or the token cannot see it. */
  pull(repo: string, pr: number): Promise<Pull | null>;
  ci(repo: string, sha: string): Promise<CiFacts>;
  /** Every submitted review, oldest first. */
  reviews(repo: string, pr: number): Promise<Review[]>;
  /** The logins that commented on the pull request's conversation. */
  commenters(repo: string, pr: number): Promise<string[]>;
  /** How many review threads are not resolved. */
  openThreads(repo: string, pr: number): Promise<number>;
  /** The deployments recorded for a commit, each with its newest status. */
  deployments(repo: string, sha: string): Promise<Deployment[]>;
  merge(repo: string, pr: number, input: { sha: string; method: string }): Promise<MergeResult>;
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

// A suite that ended this way without a single check run never got as far as running one.
const SUITE_FAILED = new Set(["failure", "startup_failure", "timed_out"]);
// How long to wait before the one second try of a merge GitHub refused because the base branch had just moved.
const BASE_MOVED_WAIT_MS = 2_000;

type CheckRun = { name: string; status: string; conclusion: string | null; check_suite?: { id?: number } | null };
type CheckSuite = {
  id: number;
  status: string | null;
  conclusion: string | null;
  latest_check_runs_count?: number;
  app?: { slug?: string; name?: string } | null;
};
type Status = { context: string; state: string };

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
        head: { sha: string };
        merge_commit_sha?: string | null;
        title?: string | null;
        body?: string | null;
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
      };
    },

    async ci(repo, sha) {
      const ref = encodeURIComponent(sha);
      const [runs, combined, suites] = await Promise.all([
        all<CheckRun>(`${repoPath(repo)}/commits/${ref}/check-runs?filter=latest`, (body) => (body as { check_runs: CheckRun[] }).check_runs),
        all<Status>(`${repoPath(repo)}/commits/${ref}/status`, (body) => (body as { statuses: Status[] }).statuses),
        all<CheckSuite>(`${repoPath(repo)}/commits/${ref}/check-suites`, (body) => (body as { check_suites: CheckSuite[] }).check_suites),
      ]);
      const pending: string[] = [];
      const failed: string[] = [];
      const running = new Set<number>(); // suites with a check run that has not finished
      for (const run of runs) {
        if (run.status !== "completed") {
          pending.push(run.name);
          if (run.check_suite?.id !== undefined) running.add(run.check_suite.id);
        } else if (!PASSED.has(run.conclusion ?? "")) failed.push(run.name);
      }
      for (const status of combined) {
        if (status.state === "pending") pending.push(status.context);
        else if (status.state !== "success") failed.push(status.context);
      }
      // A workflow makes a job's check run only when the job's turn comes, so for a moment every run
      // there is can have passed while more are still to come. The suite knows: it is not completed.
      let more = 0;
      for (const suite of suites) {
        const count = suite.latest_check_runs_count ?? 0;
        const app = suite.app?.name || suite.app?.slug || "a check suite";
        if (suite.status !== "completed") {
          // GitHub opens an empty suite on every commit for every installed app, and most never use it.
          // Only a suite that has begun counts, or one of GitHub Actions, which exists only when a workflow runs.
          const begun = count > 0 || suite.app?.slug === "github-actions";
          if (begun && !running.has(suite.id)) {
            pending.push(`${app} (more jobs to come)`);
            more += 1;
          }
        } else if (count === 0 && SUITE_FAILED.has(suite.conclusion ?? "")) {
          failed.push(`${app} (${suite.conclusion})`);
          more += 1;
        }
      }
      return { total: runs.length + combined.length + more, pending, failed };
    },

    async reviews(repo, pr) {
      const list = await all<{ user: { login: string } | null; state: string }>(`${repoPath(repo)}/pulls/${pr}/reviews`);
      return list
        .filter((review) => review.user && review.state !== "PENDING")
        .map((review) => ({ login: review.user!.login, state: review.state }));
    },

    async commenters(repo, pr) {
      const list = await all<{ user: { login: string } | null }>(`${repoPath(repo)}/issues/${pr}/comments`);
      return [...new Set(list.flatMap((comment) => (comment.user ? [comment.user.login] : [])))];
    },

    async openThreads(repo, pr) {
      // Whether a thread is resolved is only in GitHub's GraphQL API.
      const [owner, name] = repo.split("/");
      let open = 0;
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await send(graphql, {
          method: "POST",
          body: {
            query: `query($owner: String!, $name: String!, $number: Int!, $cursor: String) {
              repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                  reviewThreads(first: 100, after: $cursor) {
                    nodes { isResolved }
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
                reviewThreads: { nodes: { isResolved: boolean }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
              } | null;
            } | null;
          };
        };
        const threads = body.data?.repository?.pullRequest?.reviewThreads;
        if (!threads) {
          throw new GitHubError(`GitHub could not list the review threads of ${repo}#${pr}: ${body.errors?.[0]?.message ?? "no data"}`);
        }
        open += threads.nodes.filter((thread) => !thread.isResolved).length;
        if (!threads.pageInfo.hasNextPage) return open;
        cursor = threads.pageInfo.endCursor;
      }
      // The threads not read could be open ones, so a count cut short is not an answer.
      throw new GitHubError(`${repo}#${pr} has more than ${MAX_PAGES * PAGE} review threads, more than Backboard reads`);
    },

    async deployments(repo, sha) {
      const list = await all<{ id: number; environment: string; created_at?: string }>(
        `${repoPath(repo)}/deployments?sha=${encodeURIComponent(sha)}`,
      );
      return Promise.all(
        list.map(async (deployment) => {
          // Statuses come newest first, so the first one is where the deployment stands.
          const [newest] = await get<{ state: string }[]>(`${repoPath(repo)}/deployments/${deployment.id}/statuses?per_page=1`);
          return { environment: deployment.environment, state: newest?.state ?? "pending", at: deployment.created_at };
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
  };
}

/** The client for the running app, or null when no token is set. */
export function githubFromEnv(env: Env = process.env): GitHub | null {
  const token = githubToken(env);
  return token ? githubClient(token, { api: env.BACKBOARD_GITHUB_API?.trim() || undefined }) : null;
}
