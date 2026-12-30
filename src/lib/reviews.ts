import { count, plainLogin, sameLogin, type Review, type Verdict } from "./checks";
import type { Reaction } from "./facts";
import { UserError } from "./user-error";
import { MAX_WHY } from "./waits";

/**
 * The reviews a step's pull request needs before it is merged. The thread that
 * declares the chain says them on the step, in `reviews`: every entry of the
 * list is one review that has to be there, and any of its names can give it.
 *
 * No reviewer is named in the code or set up anywhere. A name is one of two:
 *
 *   a login on GitHub, a person's or a bot's
 *   the heading a review opens with, for a reviewer that has no login of its
 *   own and writes under somebody else's (see `signedAs`)
 *
 * A review is of a commit. It stays good when more commits come after it, and
 * the screen says how many did.
 */
export type ReviewAsk = {
  /** Who can give it. One of them is enough. */
  anyOf: string[];
  /** Why the pull request needs it, for the owner. */
  why: string | null;
};

export type ReviewAskInput = { any_of?: string[]; why?: string };

export const MAX_REVIEWS = 5;
export const MAX_REVIEWERS = 5;
const MAX_NAME = 100;

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
/** Whether two spellings name one reviewer. A phone writes ’ where a keyboard writes '. */
const sameName = (a: string, b: string) => sameLogin(straight(a), straight(b));
const straight = (name: string) => plain(name).replace(/[‘’]/g, "'");

/** Checks what a step declares in `reviews` and settles its spelling. Throws UserError with what to fix. */
export function checkReviews(key: string, inputs: ReviewAskInput[]): ReviewAsk[] {
  if (inputs.length > MAX_REVIEWS) throw new UserError(`Step "${key}" asks for ${inputs.length} reviews, and it holds at most ${MAX_REVIEWS}.`);
  return inputs.map((input) => {
    const anyOf: string[] = [];
    for (const name of (input.any_of ?? []).map(plain)) {
      if (name && !anyOf.some((other) => sameName(other, name))) anyOf.push(plainLogin(name));
    }
    const why = plain(input.why ?? "");
    if (anyOf.length === 0) throw new UserError(`Step "${key}": a review names in any_of who can give it, as a GitHub login or as the heading that reviewer opens a review with.`);
    if (anyOf.length > MAX_REVIEWERS) throw new UserError(`Step "${key}": one review names ${anyOf.length} reviewers, and it holds at most ${MAX_REVIEWERS}.`);
    const long = anyOf.find((name) => name.length > MAX_NAME);
    if (long) throw new UserError(`Step "${key}": the reviewer "${long.slice(0, 30)}..." is ${long.length} characters, and a name holds at most ${MAX_NAME}.`);
    if (why.length > MAX_WHY) throw new UserError(`Step "${key}": the why of a review is ${why.length} characters, and it holds at most ${MAX_WHY}.`);
    return { anyOf, why: why || null };
  });
}

/* ---- a review that is signed in its text ------------------------------- */

/** Who a review's text says it is by, and what it comes to. */
export type Signed = { name: string; clear: boolean };

/**
 * A review whose text opens with a heading and a verdict is by the reviewer
 * the heading names, whoever's login it was sent with:
 *
 *   ## The name of the reviewer
 *
 *   **Verdict:** clear
 *
 * The verdict is "clear" or "fix first". What follows is free. This reads the
 * text alone: github.ts takes a signature only from who can write to the
 * repository, because in a public one anybody can leave a review under any
 * heading.
 */
export function signedAs(text: string): Signed | null {
  const [first = "", second = ""] = text.split(/\r?\n/).map(plain).filter(Boolean);
  const name = /^#{1,6} (.+?)(?: #+)?$/.exec(first)?.[1];
  const verdict = /^verdict: ?(clear|fix first)\b/i.exec(second.replace(/[*_]/g, ""))?.[1];
  return name && name.length <= MAX_NAME && verdict ? { name, clear: verdict.toLowerCase() === "clear" } : null;
}

/** Who a review is by. The author's own answers in threads are on GitHub's books as reviews too, and are nobody's. */
export function writtenBy(review: Review, author: string | null): string | null {
  if (review.signed) return review.signed.name;
  return author !== null && sameLogin(review.login, author) ? null : plainLogin(review.login);
}

/* ---- where an asked review stands -------------------------------------- */

/** One finished check run of an app that is not CI: the app's login, how it ended, what the app says of it, and the open pull requests it is about. */
export type AppRun = { app: string; conclusion: string; title: string | null; prs: number[] };

/** What GitHub shows of the reviews of a pull request. */
export type Seen = {
  author: string | null;
  /** Oldest first. */
  reviews: Review[];
  reactions: Reaction[];
  /** The bots still at work. */
  reviewing: string[];
  /** The commits of the pull request, oldest first. */
  commits: string[];
  /** The apps' check runs on those commits that are about this pull request, where they were read. */
  runs: Map<string, AppRun[]>;
  /** When the owner chose to go ahead past the reviews as they stood. null when he has not. */
  waivedAt: string | null;
};

/** What one reviewer has said so far. `how` reads on from the reviewer's name. */
type Said = { state: "clear" | "fix" | "working" | "none"; how: string | null; sha?: string | null; at?: string };

/**
 * A bot that has nothing to say often leaves no review, and a bot that ran
 * into a limit of its own comments too. So a comment is no review, and these
 * are: a thumb up on the pull request, and a check run of its own that ended
 * in success. A run that was skipped or that ends "neutral" read nothing.
 */
export function quietly(name: string, seen: Pick<Seen, "reactions" | "commits" | "runs">): Said | null {
  const sha = seen.commits.findLast((commit) => seen.runs.get(commit)?.some((run) => sameName(run.app, name) && run.conclusion === "success"));
  if (sha === undefined && !quietBots(seen.reactions).some((bot) => sameName(bot, name))) return null;
  return { state: "clear", how: "had nothing to say", sha: sha ?? null };
}

/** The bots whose thumb up says that they read the pull request and have nothing to say. */
export const quietBots = (reactions: Reaction[]): string[] => reactions.filter((one) => one.content === "+1" && /\[bot\]$/i.test(one.login)).map((one) => plainLogin(one.login));

function saidBy(name: string, seen: Seen): Said {
  let side: Said | null = null; // the last review that took a side stands over one that only comments
  let comment: Said | null = null;
  for (const review of seen.reviews) {
    const by = writtenBy(review, seen.author);
    if (by === null || !sameName(by, name)) continue;
    const from = { sha: review.sha ?? null, at: review.at };
    // A dismissed review took the place of the side before it, so with it gone neither stands.
    if (review.state === "DISMISSED") side = null;
    else if (review.signed) side = { state: review.signed.clear ? "clear" : "fix", how: review.signed.clear ? "says clear" : "says fix first", ...from };
    else if (review.state === "APPROVED") side = { state: "clear", how: "approved", ...from };
    else if (review.state === "CHANGES_REQUESTED") side = { state: "fix", how: "asks for changes", ...from };
    else comment = { state: "clear", how: "reviewed", ...from };
  }
  const stands = side ?? comment ?? quietly(name, seen);
  if (stands) return stands;
  if (seen.reviewing.some((bot) => sameName(bot, name))) return { state: "working", how: "is reviewing now" };
  // Why there is none, in the bot's own words: "Review rate limited".
  const last = seen.runs.get(seen.commits.at(-1) ?? "")?.find((run) => sameName(run.app, name));
  return { state: "none", how: last?.title ? `says: ${last.title}` : null };
}

/** How long ago a review was, in commits. */
function since(sha: string | null | undefined, commits: string[]): string {
  if (!sha) return "";
  const at = commits.indexOf(sha);
  if (at === -1) return ", of a commit that was replaced since";
  const after = commits.length - 1 - at;
  return after ? `, ${count(after, "commit")} ago` : "";
}

export const reviewLabel = (ask: ReviewAsk) => `Review by ${ask.anyOf.join(" or ")}`;
/** What a verdict on one asked review is called. */
export const reviewCheck = (ask: ReviewAsk) => `review:${ask.anyOf.join("|")}`;

/** Whether the owner chose to go ahead past what was said at `at`. What is said after his press is news to him, and holds. */
export const wentPast = (waivedAt: string | null, at: string | undefined) => waivedAt !== null && !(at !== undefined && Date.parse(at) > Date.parse(waivedAt));

/**
 * Where one asked review stands. A reviewer it names who wants something fixed
 * holds it, whatever the others said. Where the owner chose to go ahead without
 * it, it is met by that, unless a reviewer asked for a fix since.
 */
export function reviewVerdict(ask: ReviewAsk, seen: Seen): Verdict {
  const said = ask.anyOf.map((name) => ({ name, ...saidBy(name, seen) }));
  const words = (state: Said["state"], of = said) =>
    of
      .filter((one) => one.state === state && one.how !== null)
      .map((one) => `${ask.anyOf.length > 1 ? `${one.name} ` : ""}${one.how}${since(one.sha, seen.commits)}`)
      .join(", ");
  const base = { check: reviewCheck(ask), label: reviewLabel(ask) };
  const fix = words("fix", said.filter((one) => !wentPast(seen.waivedAt, one.at)));
  if (fix) return { ...base, state: "failed", note: fix };
  const clear = words("clear");
  if (clear && !words("fix")) return { ...base, state: "met", note: clear };
  if (seen.waivedAt !== null) return { ...base, state: "met", note: `you went ahead without it${words("fix") && ` (${words("fix")})`}`, waived: true };
  const why = [words("working"), words("none")].filter(Boolean).join(", ");
  return { ...base, state: "waiting", note: why ? `none yet (${why})` : "none yet" };
}

/** Whether an asked review is still missing that a check run on an old commit could give. An app's login has no space in it, as most headings do. */
export function wantsRuns(asks: ReviewAsk[], read: Pick<Seen, "author" | "reviews" | "reactions">): boolean {
  const seen: Seen = { ...read, reviewing: [], commits: [], runs: new Map(), waivedAt: null };
  return asks.some((ask) => ask.anyOf.some((name) => !name.includes(" ")) && reviewVerdict(ask, seen).state === "waiting");
}

/** The reviewers nobody asked for who want something fixed. They hold a step as well, in one verdict. */
export function unaskedVerdict(asks: ReviewAsk[], seen: Seen): Verdict[] {
  const names: string[] = [];
  for (const review of seen.reviews) {
    const by = writtenBy(review, seen.author);
    if (by !== null && ![...names, ...asks.flatMap((ask) => ask.anyOf)].some((other) => sameName(other, by))) names.push(by);
  }
  const fix = names.map((name) => ({ name, ...saidBy(name, seen) })).filter((one) => one.state === "fix");
  if (fix.length === 0) return [];
  const held = fix.filter((one) => !wentPast(seen.waivedAt, one.at));
  const words = (list: typeof fix) => list.map((one) => `${one.name} ${one.how}${since(one.sha, seen.commits)}`).join(", ");
  const base = { check: "review", label: "Reviews" };
  return [held.length ? { ...base, state: "failed", note: words(held) } : { ...base, state: "met", note: `you went ahead (${words(fix)})`, waived: true }];
}
