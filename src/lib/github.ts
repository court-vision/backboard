import type { CiFacts, Deployment, FailedRun, Review } from "./checks";
import type { CiCheck, PullAbout, Reaction, Thread } from "./facts";
import { GitHubMemory, sharedMemory, type Door } from "./github-memory";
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

/**
 * GitHub could not be read: the network, a bad token, or its own failure.
 * `passes` is true when that can be over in a while with nobody doing anything,
 * so that asking again is worth it.
 */
export class GitHubError extends Error {
  constructor(
    message: string,
    readonly passes = false,
  ) {
    super(message);
  }
}

export const LIMIT_WORDS = "GitHub takes no more requests";

/** GitHub was asked for more than it allows. It did nothing of what was asked. */
export class GitHubLimit extends GitHubError {
  constructor(
    words: string,
    /** When it takes requests again, in milliseconds. null when it did not say. */
    readonly until: number | null,
  ) {
    super(words, true);
  }
}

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
// How long nothing is sent after GitHub refused for its limit and did not say until when. It asks for a minute at least.
const SHUT_MS = 60_000;
// GitHub's clock and this one can differ a little, and a moment too early is refused again.
const SHUT_MARGIN_MS = 5_000;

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
/** The same with nothing else in it. GitHub sends some four kilobytes for each. */
const checkRun = (run: CheckRun): CheckRun => ({
  id: run.id,
  name: run.name,
  status: run.status,
  started_at: run.started_at,
  conclusion: run.conclusion,
  html_url: run.html_url,
  details_url: run.details_url,
  check_suite: run.check_suite && { id: run.check_suite.id },
  app: run.app && { slug: run.app.slug },
  output: run.output && { title: run.output.title },
  pull_requests: run.pull_requests?.map((pull) => ({ number: pull.number })),
});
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

function toPull(said: unknown): Pull {
  const body = said as {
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
}

type Answer = { status: number; ok: boolean; mark: string | null; body: unknown };

const saidWhy = (body: unknown): string => {
  const { message, errors } = (body ?? {}) as { message?: unknown; errors?: { message?: unknown }[] };
  return text(message) ?? (Array.isArray(errors) ? text(errors[0]?.message) : null) ?? "";
};

/** Whether an answer says that GitHub was asked for more than it allows. GraphQL can say so in an answer that is otherwise fine. */
function overLimit(response: Response, body: unknown): boolean {
  if (response.status === 429) return true;
  if (response.status === 403) return response.headers.has("retry-after") || /rate limit/i.test(saidWhy(body));
  const { errors } = (body ?? {}) as { errors?: { type?: unknown; message?: unknown }[] };
  return Array.isArray(errors) && errors.some((error) => /^RATE_LIMIT/i.test(String(error.type)) || /rate limit/i.test(String(error.message)));
}

/** When GitHub says it takes requests again, in milliseconds, or null when it does not say. */
function opensAt({ headers }: Response): number | null {
  const after = Number(headers.get("retry-after") ?? Number.NaN);
  const reset = headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset") ?? Number.NaN) : Number.NaN;
  // It has more than one limit, and both can be used up.
  const named = [Date.now() + after * 1_000, reset * 1_000].filter(Number.isFinite);
  return named.length ? Math.max(...named) + SHUT_MARGIN_MS : null;
}

/** The GitHub REST and GraphQL client the running app uses. `memory` is what it knows from the requests before. */
export function githubClient(
  token: string,
  options: { api?: string; fetchImpl?: typeof fetch; baseMovedWaitMs?: number; memory?: GitHubMemory } = {},
): GitHub {
  const api = (options.api ?? "https://api.github.com").replace(/\/+$/, "");
  const graphql = graphqlUrl(api);
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseMovedWaitMs = options.baseMovedWaitMs ?? BASE_MOVED_WAIT_MS;
  const memory = options.memory ?? new GitHubMemory();

  /** `path` is a REST path under `api`, or a whole address. With `mark`, GitHub answers 304 when what it said under that mark still holds. */
  async function send(path: string, init: { method?: string; body?: unknown; mark?: string } = {}): Promise<Answer> {
    const door: Door = path === graphql ? "graphql" : "rest";
    const shut = memory.shutFor(door);
    if (shut) throw new GitHubLimit(shut.words, shut.until);
    let response: Response;
    let body: unknown;
    try {
      response = await fetchImpl(path.startsWith("/") ? `${api}${path}` : path, {
        method: init.method ?? "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "backboard",
          "x-github-api-version": "2022-11-28",
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...(init.mark === undefined ? {} : { "if-none-match": init.mark }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // The time counts for the body too. One that breaks off is no answer, and one that is no JSON says nothing.
      const sent = await response.text();
      try {
        body = JSON.parse(sent);
      } catch {
        body = null;
      }
    } catch (error) {
      throw new GitHubError(`GitHub could not be reached: ${error instanceof Error ? error.message : String(error)}`, true);
    }
    if (overLimit(response, body)) {
      const until = opensAt(response);
      const words = `${LIMIT_WORDS} ${until === null ? "for a while" : `until ${new Date(until).toISOString()}`}: its limit is used up`;
      const own = { until: until ?? Date.now() + SHUT_MS, words };
      const shut = memory.shutUntil(door, own);
      console.warn(`backboard: ${words}. It said: ${saidWhy(body)}`);
      throw new GitHubLimit(shut.words, shut === own ? until : shut.until);
    }
    return { status: response.status, ok: response.ok, mark: response.headers.get("etag"), body };
  }

  const why = (answer: Answer) => saidWhy(answer.body) || `HTTP ${answer.status}`;
  /** The error for an answer that is a no. What went wrong at GitHub passes; what it has against the request does not. */
  const no = (answer: Answer, what: string) => new GitHubError(`GitHub answered ${answer.status} ${what}: ${why(answer)}`, answer.status >= 500);

  /**
   * What `keep` takes out of GitHub's answer at `path`, or null when GitHub has
   * nothing there. It is kept with GitHub's mark and handed out again while the
   * mark holds, so `keep` is the same for everyone who reads that path, and
   * takes no more than is used.
   */
  async function find<T extends object>(path: string, keep: (body: unknown) => T): Promise<T | null> {
    const before = memory.at(path);
    const answer = await send(path, { mark: before?.mark });
    if (answer.status === 304 && before) {
      memory.keep(path, before.mark, before.said);
      return before.said as T;
    }
    if (answer.status === 404) return null;
    // An answer with nothing in it was cut off on the way.
    if (!answer.ok || answer.body === null) throw answer.ok ? new GitHubError(`GitHub's answer for ${path} could not be read`, true) : no(answer, `for ${path}`);
    const said = keep(answer.body);
    memory.keep(path, answer.mark, said);
    return said;
  }

  async function get<T extends object>(path: string, keep: (body: unknown) => T): Promise<T> {
    const said = await find(path, keep);
    if (said === null) throw new GitHubError(`GitHub answered 404 for ${path}: Not Found`);
    return said;
  }

  /** Every page of a list. `keep` gives what is used of each entry, one for one. */
  async function all<T>(path: string, keep: (body: unknown) => T[]): Promise<T[]> {
    const out: T[] = [];
    const joiner = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = await get(`${path}${joiner}per_page=${PAGE}&page=${page}`, keep);
      out.push(...items);
      if (items.length < PAGE) return out;
    }
    // A list cut short could hide a failed check or a missing review, so it is not an answer.
    throw new GitHubError(`GitHub has more than ${MAX_PAGES * PAGE} entries for ${path}, more than Backboard reads`);
  }

  const repoPath = (repo: string) => `/repos/${repo.split("/").map(encodeURIComponent).join("/")}`;

  const checkRuns = (repo: string, sha: string) =>
    all(`${repoPath(repo)}/commits/${encodeURIComponent(sha)}/check-runs?filter=latest`, (body) => (body as { check_runs: CheckRun[] }).check_runs.map(checkRun));

  /** Whether somebody can write to a repository. GitHub answers "write" for its Maintain role too, and "read" for Triage. */
  async function canWrite(repo: string, login: string): Promise<boolean> {
    const found = await find(`${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission`, (body) => ({ permission: (body as { permission?: string }).permission }));
    return found?.permission === "admin" || found?.permission === "write";
  }

  return {
    pull(repo, pr) {
      return find(`${repoPath(repo)}/pulls/${pr}`, toPull);
    },

    async ci(repo, sha) {
      const commit = `${repoPath(repo)}/commits/${encodeURIComponent(sha)}`;
      const [runs, combined, suites] = await Promise.all([
        checkRuns(repo, sha),
        all(`${commit}/status`, (body) => (body as { statuses: Status[] }).statuses.map(({ context, state, target_url }): Status => ({ context, state, target_url }))),
        all(`${commit}/check-suites`, (body) =>
          (body as { check_suites: CheckSuite[] }).check_suites.map(
            ({ id, status, conclusion, latest_check_runs_count, app }): CheckSuite => ({ id, status, conclusion, latest_check_runs_count, app: app && { slug: app.slug, name: app.name } }),
          ),
        ),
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
      type Sent = { user: { login: string } | null; state: string; submitted_at?: string; commit_id?: string | null; body?: string | null; author_association?: string };
      const list = await all(`${repoPath(repo)}/pulls/${pr}/reviews`, (body) =>
        (body as Sent[]).map((review) =>
          review.user && review.state !== "PENDING"
            ? {
                login: review.user.login,
                state: review.state,
                at: review.submitted_at,
                sha: text(review.commit_id),
                signed: INSIDERS.has(review.author_association ?? "") ? signedAs(review.body ?? "") : null,
              }
            : null,
        ),
      );
      const found = list.filter((review) => review !== null);
      // A member of the organization may only be able to read, so whether a sender can write is asked, once each.
      const senders = [...new Set(found.flatMap((review) => (review.signed ? [review.login] : [])))];
      const writers = new Map(await Promise.all(senders.map(async (login): Promise<[string, boolean]> => [login, await canWrite(repo, login)])));
      return found.map((review) => (writers.get(review.login) ? review : { ...review, signed: null }));
    },

    async commits(repo, pr) {
      return all(`${repoPath(repo)}/pulls/${pr}/commits`, (body) => (body as { sha: string }[]).map((commit) => commit.sha));
    },

    async appRuns(repo, sha) {
      return (await checkRuns(repo, sha)).flatMap((run) =>
        run.status === "completed" && run.app?.slug && run.app.slug !== "github-actions"
          ? [{ app: run.app.slug, conclusion: run.conclusion ?? "", title: text(run.output?.title), prs: (run.pull_requests ?? []).map((pull) => pull.number) }]
          : [],
      );
    },

    async commenters(repo, pr) {
      const list = await all(`${repoPath(repo)}/issues/${pr}/comments`, (body) => (body as { user: { login: string } | null }[]).map((comment) => comment.user?.login ?? null));
      return [...new Set(list)].filter((login) => login !== null);
    },

    async reactions(repo, pr) {
      const list = await all(`${repoPath(repo)}/issues/${pr}/reactions`, (body) =>
        (body as { user: { login: string } | null; content: string; created_at: string }[]).map((one) => (one.user ? { login: one.user.login, content: one.content, at: one.created_at } : null)),
      );
      return list.filter((one) => one !== null);
    },

    async threads(repo, pr) {
      // Whether a thread is resolved is only in GitHub's GraphQL API.
      const [owner, name] = repo.split("/");
      const found: Thread[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const answer = await send(graphql, {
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
        if (!answer.ok) throw no(answer, `for the review threads of ${repo}#${pr}`);
        const body = (answer.body ?? {}) as {
          errors?: { type?: string; message: string }[];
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
          // GraphQL answers 200 to nearly everything. A no has a type, such as NOT_FOUND or FORBIDDEN. A failure of its own, or half an answer, has none.
          const passes = !body.errors?.some((error) => error.type);
          throw new GitHubError(`GitHub could not list the review threads of ${repo}#${pr}: ${body.errors?.[0]?.message ?? "no data"}`, passes);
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
      type Sent = { id: number; environment: string; created_at?: string };
      type Said = { state: string; created_at?: string };
      const list = await all(`${repoPath(repo)}/deployments?sha=${encodeURIComponent(sha)}`, (body) =>
        (body as Sent[]).map(({ id, environment, created_at }): Sent => ({ id, environment, created_at })),
      );
      return Promise.all(
        list.map(async (deployment) => {
          // Statuses come newest first, so the first one is where the deployment stands.
          const [newest] = await get(`${repoPath(repo)}/deployments/${deployment.id}/statuses?per_page=1`, (body) =>
            (body as Said[]).map(({ state, created_at }): Said => ({ state, created_at })),
          );
          return { environment: deployment.environment, state: newest?.state ?? "pending", at: deployment.created_at, saidAt: newest?.created_at };
        }),
      );
    },

    async merge(repo, pr, input) {
      const once = async (): Promise<MergeResult & { status?: number }> => {
        const answer = await send(`${repoPath(repo)}/pulls/${pr}/merge`, {
          method: "PUT",
          // `sha` makes GitHub refuse if the branch moved since its checks were read.
          body: { sha: input.sha, merge_method: input.method },
        });
        if (answer.ok) {
          if (answer.body === null) throw new GitHubError(`GitHub's answer to the merge of ${repo}#${pr} could not be read`, true);
          const body = answer.body as { sha?: string; merged?: boolean; message?: string };
          if (body.merged && body.sha) return { ok: true, sha: body.sha };
          return { ok: false, message: body.message ?? "GitHub did not say why" };
        }
        // 405 not mergeable, 409 the head moved, 403 or 404 not allowed: all are GitHub saying no.
        if ([403, 404, 405, 409, 422].includes(answer.status)) {
          return { ok: false, message: why(answer), status: answer.status };
        }
        throw no(answer, `to the merge of ${repo}#${pr}`);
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
      const answer = await send(`${repoPath(repo)}/actions/jobs/${id}/rerun`, { method: "POST" });
      if (answer.ok) return { ok: true };
      if ([403, 404, 409, 422].includes(answer.status)) return { ok: false, message: why(answer) };
      throw no(answer, `to running job ${id} of ${repo} again`);
    },
  };
}

/** The client for the running app, or null when no token is set. */
export function githubFromEnv(env: Env = process.env): GitHub | null {
  const token = githubToken(env);
  if (!token) return null;
  const api = env.BACKBOARD_GITHUB_API?.trim() || undefined;
  return githubClient(token, { api, memory: sharedMemory(`${api ?? ""} ${token}`) });
}
