import type { CiFacts, Deployment, FailedRun, Review } from "../checks";
import type { PullAbout, Reaction, Thread } from "../facts";
import { GitHubError, GitHubLimit, type GitHub, type MergeResult, type Pull, type RunAgainResult } from "../github";
import type { AppRun } from "../reviews";

/** One pull request as the stand-in GitHub holds it. Tests change these fields to say what happened. */
export type FakePull = {
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  mergeable: boolean | null;
  headSha: string;
  mergeSha: string | null;
  /** The tests that only care whether CI passed leave out the list of its checks. */
  ci: Omit<CiFacts, "checks" | "failedRuns" | "busyApps"> & Partial<CiFacts>;
  reviews: Review[];
  commenters: string[];
  reactions: Reaction[];
  threads: Thread[];
  /** Its commits, oldest first. Left out, it has the one it is at. */
  commits?: string[];
  /** The apps' check runs that are about it, by commit. */
  runs: Record<string, Omit<AppRun, "prs">[]>;
  about: PullAbout;
  asked: string[];
  askedBots: string[];
  /** The deployments of the merge commit. Empty until a test says a deploy started. */
  deployments: Deployment[];
  /** When set, GitHub refuses the merge with this message. */
  refuse?: string;
  title: string;
  /** The description. Empty unless a test writes one. */
  body: string;
};

const GREEN = { total: 3, pending: [], failed: [] };

/** What GitHub says of a pull request nothing else is known of. */
export const ABOUT: PullAbout = {
  author: "jlkendrick",
  branch: "claude/work",
  base: "main",
  openedAt: "2026-12-14T00:00:00Z",
  mergedAt: null,
  additions: 40,
  deletions: 2,
  files: 3,
  commits: 1,
};

/** One failed check run of GitHub Actions, and what CI says of a commit that has it and one check that passed. */
export const failedRun = (name: string, id: number, startedAt: string, again: FailedRun["again"] = "yes"): FailedRun => ({ name, id, startedAt, again });
export const red = (...runs: FailedRun[]): Omit<CiFacts, "busyApps"> => ({
  total: runs.length + 1,
  pending: [],
  failed: runs.map((run) => run.name),
  checks: [{ name: "lint", state: "passed", url: null }, ...runs.map((run) => ({ name: run.name, state: "failed" as const, url: null }))],
  failedRuns: runs,
});

/** `n` review threads that are still open. */
export const openThreads = (n: number, by = "coderabbitai"): Thread[] => Array.from({ length: n }, () => ({ by, resolved: false }));

/** A GitHub that lives in memory. Tests only. */
export class FakeGitHub implements GitHub {
  pulls = new Map<string, FakePull>();
  /** Every merge that landed, in order, as "owner/repo#n". */
  merges: string[] = [];
  /** How many times a merge was asked for, whether or not it landed. */
  mergeAttempts = 0;
  /** Every check that was run again, in order, as "owner/repo:id". */
  ranAgain: string[] = [];
  /** When set, GitHub refuses to run a check again with this message. */
  refuseRunAgain: string | null = null;
  /** Runs while GitHub is asked to run a check again, before it answers. */
  duringRunAgain: (() => Promise<void>) | null = null;
  /** How many times each kind of fact was read. */
  reads = { pull: 0, ci: 0, reviews: 0, commenters: 0, reactions: 0, threads: 0, commits: 0, appRuns: 0, deployments: 0 };
  /** When true, every read fails the way an outage would. */
  down = false;
  /** How many times it was asked for anything, in vain or not. */
  asked = 0;
  /** Whether what is wrong while it is down can be over by itself. */
  passes = true;
  /** While set, GitHub refuses everything for its limit, and says until when (null: it does not say). */
  limitUntil?: number | null;
  /** The kinds of fact that cannot be read while the rest can. */
  broken = new Set<keyof FakeGitHub["reads"]>();
  /** Runs just before a merge lands, so a test can make something happen in that moment. */
  beforeMerge: (() => Promise<void>) | null = null;

  /** Adds a pull request that is open, green and has nothing against it. */
  add(name: string, over: Partial<FakePull> = {}): FakePull {
    const pull: FakePull = {
      state: "open",
      merged: false,
      draft: false,
      mergeable: true,
      headSha: `head-${name}`,
      mergeSha: null,
      ci: { ...GREEN },
      reviews: [],
      commenters: [],
      reactions: [],
      threads: [],
      runs: {},
      about: { ...ABOUT },
      asked: [],
      askedBots: [],
      deployments: [],
      title: `The title of ${name}`,
      body: "",
      ...over,
    };
    this.pulls.set(name.toLowerCase(), pull);
    return pull;
  }

  get(repo: string, pr: number): FakePull | undefined {
    return this.pulls.get(`${repo}#${pr}`.toLowerCase());
  }

  /** The pull request whose head or merge commit is `sha`. */
  private bySha(repo: string, sha: string): FakePull | undefined {
    for (const [name, pull] of this.pulls) {
      if (name.startsWith(`${repo.toLowerCase()}#`) && (pull.headSha === sha || pull.mergeSha === sha)) return pull;
    }
    return undefined;
  }

  private check(kind?: keyof FakeGitHub["reads"]): void {
    this.asked += 1;
    if (this.limitUntil !== undefined) throw new GitHubLimit("GitHub takes no more requests", this.limitUntil);
    if (this.down || (kind && this.broken.has(kind))) throw new GitHubError("GitHub could not be reached: it is down in this test", this.passes);
  }

  async pull(repo: string, pr: number): Promise<Pull | null> {
    this.check("pull");
    this.reads.pull += 1;
    const pull = this.get(repo, pr);
    if (!pull) return null;
    return {
      state: pull.state,
      merged: pull.merged,
      draft: pull.draft,
      mergeable: pull.mergeable,
      headSha: pull.headSha,
      mergeSha: pull.mergeSha,
      title: pull.title,
      body: pull.body,
      about: pull.about,
      asked: pull.asked,
      askedBots: pull.askedBots,
    };
  }

  async ci(repo: string, sha: string): Promise<CiFacts> {
    this.check("ci");
    this.reads.ci += 1;
    return { checks: [], failedRuns: [], busyApps: [], ...(this.bySha(repo, sha)?.ci ?? { total: 0, pending: [], failed: [] }) };
  }

  async reviews(repo: string, pr: number): Promise<Review[]> {
    this.check("reviews");
    this.reads.reviews += 1;
    return this.get(repo, pr)?.reviews ?? [];
  }

  async commenters(repo: string, pr: number): Promise<string[]> {
    this.check("commenters");
    this.reads.commenters += 1;
    return this.get(repo, pr)?.commenters ?? [];
  }

  async reactions(repo: string, pr: number): Promise<Reaction[]> {
    this.check("reactions");
    this.reads.reactions += 1;
    return this.get(repo, pr)?.reactions ?? [];
  }

  async threads(repo: string, pr: number): Promise<Thread[]> {
    this.check("threads");
    this.reads.threads += 1;
    return this.get(repo, pr)?.threads ?? [];
  }

  async commits(repo: string, pr: number): Promise<string[]> {
    this.check("commits");
    this.reads.commits += 1;
    const pull = this.get(repo, pr);
    return pull ? (pull.commits ?? [pull.headSha]) : [];
  }

  async appRuns(repo: string, sha: string): Promise<AppRun[]> {
    this.check("appRuns");
    this.reads.appRuns += 1;
    const of = `${repo.toLowerCase()}#`;
    // Every run on the commit, whichever pull request it is about. GitHub names the open ones.
    return [...this.pulls].flatMap(([name, pull]) =>
      name.startsWith(of) ? (pull.runs[sha] ?? []).map((run) => ({ ...run, prs: pull.state === "open" ? [Number(name.slice(of.length))] : [] })) : [],
    );
  }

  async deployments(repo: string, sha: string): Promise<Deployment[]> {
    this.check("deployments");
    this.reads.deployments += 1;
    return this.bySha(repo, sha)?.deployments ?? [];
  }

  async merge(repo: string, pr: number, input: { sha: string; method: string }): Promise<MergeResult> {
    this.check();
    this.mergeAttempts += 1;
    const pull = this.get(repo, pr);
    if (!pull) return { ok: false, message: "Not Found" };
    if (this.beforeMerge) await this.beforeMerge();
    if (pull.merged) return { ok: false, message: "Pull Request is not mergeable" };
    if (pull.refuse) return { ok: false, message: pull.refuse };
    if (input.sha !== pull.headSha) return { ok: false, message: "Head branch was modified. Review and try the merge again." };
    this.merges.push(`${repo}#${pr}`);
    pull.merged = true;
    pull.state = "closed";
    pull.mergeSha = `merge-${repo}#${pr}`;
    return { ok: true, sha: pull.mergeSha };
  }

  async runAgain(repo: string, id: number): Promise<RunAgainResult> {
    this.check();
    if (this.duringRunAgain) await this.duringRunAgain();
    if (this.refuseRunAgain) return { ok: false, message: this.refuseRunAgain };
    this.ranAgain.push(`${repo}:${id}`);
    return { ok: true };
  }
}
