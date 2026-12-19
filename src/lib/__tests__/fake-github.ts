import type { CiFacts, Deployment, Review } from "../checks";
import { GitHubError, type GitHub, type MergeResult, type Pull } from "../github";

/** One pull request as the stand-in GitHub holds it. Tests change these fields to say what happened. */
export type FakePull = {
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  mergeable: boolean | null;
  headSha: string;
  mergeSha: string | null;
  ci: CiFacts;
  reviews: Review[];
  commenters: string[];
  openThreads: number;
  /** The deployments of the merge commit. Empty until a test says a deploy started. */
  deployments: Deployment[];
  /** When set, GitHub refuses the merge with this message. */
  refuse?: string;
  title: string;
  /** The description. Empty unless a test writes one. */
  body: string;
};

const GREEN: CiFacts = { total: 3, pending: [], failed: [] };

/** A GitHub that lives in memory. Tests only. */
export class FakeGitHub implements GitHub {
  pulls = new Map<string, FakePull>();
  /** Every merge that landed, in order, as "owner/repo#n". */
  merges: string[] = [];
  /** How many times a merge was asked for, whether or not it landed. */
  mergeAttempts = 0;
  /** How many times each kind of fact was read. */
  reads = { pull: 0, ci: 0, reviews: 0, commenters: 0, openThreads: 0, deployments: 0 };
  /** When true, every read fails the way an outage would. */
  down = false;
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
      openThreads: 0,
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

  private check(): void {
    if (this.down) throw new GitHubError("GitHub could not be reached: it is down in this test");
  }

  async pull(repo: string, pr: number): Promise<Pull | null> {
    this.check();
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
    };
  }

  async ci(repo: string, sha: string): Promise<CiFacts> {
    this.check();
    this.reads.ci += 1;
    return this.bySha(repo, sha)?.ci ?? { total: 0, pending: [], failed: [] };
  }

  async reviews(repo: string, pr: number): Promise<Review[]> {
    this.check();
    this.reads.reviews += 1;
    return this.get(repo, pr)?.reviews ?? [];
  }

  async commenters(repo: string, pr: number): Promise<string[]> {
    this.check();
    this.reads.commenters += 1;
    return this.get(repo, pr)?.commenters ?? [];
  }

  async openThreads(repo: string, pr: number): Promise<number> {
    this.check();
    this.reads.openThreads += 1;
    return this.get(repo, pr)?.openThreads ?? 0;
  }

  async deployments(repo: string, sha: string): Promise<Deployment[]> {
    this.check();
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
}
