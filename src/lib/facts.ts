import { plainLogin, sameLogin, type Review } from "./checks";
import { writtenBy } from "./reviews";

/**
 * What the screen says of a step's pull request beside the checks the chain
 * runs on: how big it is, what each check on its last commit said, and who
 * reviewed it, with how many of their threads are open. GitHub is the source
 * of all of it. It is kept on the step each time GitHub is read, and nothing
 * here decides whether a step may merge: that is checks.ts.
 */

/** "later" is a red check that waits for another step of the chain (needs.ts). */
export type CiState = "passed" | "skipped" | "running" | "failed" | "later";
/** One check run or commit status on the pull request's last commit. */
export type CiCheck = { name: string; state: CiState; url: string | null };

/** One review thread: who opened it and when, and whether it was resolved. */
export type Thread = { by: string | null; resolved: boolean; at?: string };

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

export type ReviewerSaid = "approved" | "changes" | "dismissed" | "clear" | "fix" | "reviewed" | "quiet" | "reviewing" | "asked";
export type Reviewer = {
  /** Their login, or the name their review is signed with. */
  login: string;
  /**
   * The last thing they said of the whole pull request. "clear" and "fix" are the verdict of a signed review, "quiet" is a
   * bot that read it and had nothing to say, "reviewing" one at work, and "asked" a reviewer who has not answered yet.
   */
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

const BOT = /\[bot\]$/i;
/** GitHub ends a bot's login with "[bot]". Its `type` is no help: on a reaction a bot's can read "User". */
export const isBot = (login: string) => BOT.test(login);

/** An emoji someone put on the pull request itself. */
export type Reaction = { login: string; content: string; at: string };

/** A bot that stopped without a word leaves its eyes behind. Past this they say nothing. */
const EYES_HOLD_MS = 30 * 60_000;

/**
 * The review bots that are still at work on an open pull request. No bot is
 * named here or set up anywhere: one counts by what it shows on GitHub, so a
 * bot that is added or dropped needs no change. A bot is at work when
 *
 *   it was asked for a review and has not given one,
 *   it put eyes on the pull request, and has not reviewed or reacted since, or
 *   it takes part in the pull request and a check run of its own has not finished.
 *
 * One that has shown nothing yet cannot be known, and one that finished with
 * nothing to say has answered.
 */
export function reviewingBots(input: {
  /** The bots GitHub lists as asked for a review. It drops one once it reviews. */
  asked: string[];
  reactions: Reaction[];
  reviews: Review[];
  commenters: string[];
  busyApps: string[];
  now: number;
}): string[] {
  const found = [...input.asked];
  for (const eyes of input.reactions) {
    if (eyes.content !== "eyes" || !isBot(eyes.login)) continue;
    if (input.now - Date.parse(eyes.at) > EYES_HOLD_MS) continue;
    // GitHub's times are whole seconds, so an answer can carry the same one as the eyes.
    const since = (one: { login: string; at?: string }) => sameLogin(one.login, eyes.login) && one.at !== undefined && one.at >= eyes.at;
    const answered = input.reviews.some(since) || input.reactions.some((one) => one.content !== "eyes" && since(one));
    if (!answered) found.push(eyes.login);
  }
  // An app acts as "<its short name>[bot]". CI and deploys have check runs too, so only one that speaks up here counts.
  const here = [...input.commenters, ...input.reviews.map((review) => review.login)].filter(isBot);
  found.push(...input.busyApps.filter((app) => here.some((login) => sameLogin(login, app))));
  return found.map(plainLogin).filter((login, index, all) => all.findIndex((other) => sameLogin(other, login)) === index);
}

const SAID: Record<string, ReviewerSaid> = { APPROVED: "approved", CHANGES_REQUESTED: "changes", DISMISSED: "dismissed" };

/**
 * Who reviewed a pull request, in the order they first did, then the bots at
 * work on it, then who was asked and has not answered. A reviewer is someone
 * who submitted a review or opened a review thread, or a bot that read it and
 * had nothing to say (`quiet`). The author answering threads leaves reviews on
 * GitHub's books too, so the author counts only with a thread of their own. A
 * review that is signed is its signer's, whoever sent it.
 */
export function reviewersOf(input: { author: string | null; asked: string[]; quiet?: string[]; reviewing: string[]; reviews: Review[]; threads: Thread[] }): Reviewer[] {
  const found: Reviewer[] = [];
  const of = (login: string): Reviewer => {
    let one = found.find((other) => sameLogin(other.login, login));
    if (!one) {
      one = { login: plainLogin(login), said: "reviewed", open: 0, resolved: 0 };
      found.push(one);
    }
    return one;
  };
  for (const review of input.reviews) {
    const by = writtenBy(review, input.author);
    if (by === null) continue;
    const one = of(by);
    // "COMMENTED" takes no side, so it leaves an earlier approval or ask for changes standing.
    one.said = SAID[review.state] ?? (review.signed ? (review.signed.clear ? "clear" : "fix") : one.said);
  }
  for (const thread of input.threads) {
    if (thread.by === null) continue;
    const one = of(thread.by);
    if (thread.resolved) one.resolved += 1;
    else one.open += 1;
  }
  for (const login of input.quiet ?? []) {
    if (!found.some((one) => sameLogin(one.login, login))) of(login).said = "quiet";
  }
  for (const login of input.reviewing) {
    const one = of(login);
    // A side it took before still stands while it looks again.
    if (one.said === "reviewed" || one.said === "quiet") one.said = "reviewing";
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
