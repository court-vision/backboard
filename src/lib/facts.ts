import { sameLogin, type Review } from "./checks";

/**
 * What the screen says of a step's pull request beside the checks the chain
 * runs on: how big it is, what each check on its last commit said, and who
 * reviewed it, with how many of their threads are open. GitHub is the source
 * of all of it. It is kept on the step each time GitHub is read, and nothing
 * here decides whether a step may merge: that is checks.ts.
 */

export type CiState = "passed" | "skipped" | "running" | "failed";
/** One check run or commit status on the pull request's last commit. */
export type CiCheck = { name: string; state: CiState; url: string | null };

/** One review thread: who opened it, and whether it was resolved. */
export type Thread = { by: string | null; resolved: boolean };

/** What a pull request's own page on GitHub says of it. */
export type PullAbout = {
  author: string | null;
  branch: string | null;
  base: string | null;
  openedAt: string | null;
  mergedAt: string | null;
  additions: number;
  deletions: number;
  files: number;
  commits: number;
};

export type ReviewerSaid = "approved" | "changes" | "dismissed" | "reviewed" | "asked";
export type Reviewer = {
  login: string;
  /** The last thing they said of the whole pull request. "asked" is a reviewer who has not answered yet. */
  said: ReviewerSaid;
  /** The review threads they opened: how many are still open, and how many are resolved. */
  open: number;
  resolved: number;
};

/** A part that could not be read is null, which is not the same as empty. */
export type PullFacts = PullAbout & {
  ci: CiCheck[] | null;
  reviewers: Reviewer[] | null;
  /** Who commented on the pull request without reviewing it. */
  commented: string[] | null;
};

/** A login as people write it: GitHub ends a bot's with "[bot]". */
export const plainLogin = (login: string) => login.replace(/\[bot\]$/i, "");

const SAID: Record<string, ReviewerSaid> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", DISMISSED: "dismissed" };

/**
 * Who reviewed a pull request, in the order they first did, then who was asked
 * and has not answered. A reviewer is someone who submitted a review or opened
 * a review thread. The author answering threads leaves reviews on GitHub's
 * books too, so the author counts only with a thread of their own.
 */
export function reviewersOf(input: { author: string | null; asked: string[]; reviews: Review[]; threads: Thread[] }): Reviewer[] {
  const found: Reviewer[] = [];
  const of = (login: string): Reviewer => {
    let one = found.find((other) => sameLogin(other.login, login));
    if (!one) {
      one = { login: plainLogin(login), said: "reviewed", open: 0, resolved: 0 };
      found.push(one);
    }
    return one;
  };
  const isAuthor = (login: string) => input.author !== null && sameLogin(login, input.author);
  for (const review of input.reviews) {
    if (isAuthor(review.login)) continue;
    const one = of(review.login);
    // "COMMENTED" takes no side, so it leaves an earlier approval or ask for changes standing.
    one.said = SAID[review.state] ?? one.said;
  }
  for (const thread of input.threads) {
    if (thread.by === null) continue;
    const one = of(thread.by);
    if (thread.resolved) one.resolved += 1;
    else one.open += 1;
  }
  for (const login of input.asked) {
    // Asked again after a review: what they said before still stands beside it.
    if (!found.some((one) => sameLogin(one.login, login))) found.push({ login: plainLogin(login), said: "asked", open: 0, resolved: 0 });
  }
  return found;
}

/** Who only commented: not the author, and nobody already listed as a reviewer. */
export function onlyCommented(author: string | null, commenters: string[], reviewers: Reviewer[]): string[] {
  return commenters
    .filter((login) => !(author !== null && sameLogin(login, author)))
    .filter((login) => !reviewers.some((one) => one.said !== "asked" && sameLogin(one.login, login)))
    .map(plainLogin);
}
