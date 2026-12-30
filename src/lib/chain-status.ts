import { CHECK_AFTER, parseCheck, type Verdict } from "./checks";
import { type Chain, type Step, type StepState, type Unread } from "./chain";
import { standingWaits, type Wait } from "./waits";

/**
 * Where a merge chain stands as a whole, in a word: the status the screen
 * shows beside the chain and on its row in the list. It is read off the steps
 * each time, so it cannot say something else than they do.
 */

export type ChainState =
  | "unread" // GitHub has not been read for every step yet
  | "blocked" // someone has to act: a check says no, a merge or a deploy failed, or a deploy went silent
  | "wait" // not started, and a wait tells the owner to hold off
  | "checking" // not started, and a check has not passed yet but will by itself
  | "ready" // not started, and nothing stands in the way
  | "running"
  | "done";

export type ChainStatus = {
  state: ChainState;
  /** The state in a word or two. */
  label: string;
  /** What it comes down to right now, one line for each step that says something. */
  why: string[];
  /** The waits that tell the owner to hold off, whatever the state is. They hold nothing themselves. */
  waits: Wait[];
  done: number;
  total: number;
};

const LABEL: Record<ChainState, string> = {
  unread: "Not read yet",
  blocked: "Blocked",
  wait: "Wait",
  checking: "Waiting on checks",
  ready: "Ready to merge",
  running: "Running",
  done: "Done",
};

/** The states in which someone has to look at a step. */
/** The states in which somebody has to act on a step. */
export const HELD: StepState[] = ["blocked", "failed", "stuck"];

/** What a step's checks say against merging it, apart from waiting for its turn. */
const against = (step: Step, state: Verdict["state"]) => step.checks.filter((verdict) => verdict.state === state && verdict.check !== CHECK_AFTER && !verdict.turn);
const said = (verdicts: Verdict[]) => verdicts.map((verdict) => `${verdict.label}: ${verdict.note}`).join("; ");

/** Whether a check is about someone's review, a bot's or a person's. */
const isReview = (verdict: Verdict) => ["threads", "review"].includes(parseCheck(verdict.check).name);
/** True when all these checks wait for is a review. */
const onReviews = (waiting: Verdict[]) => waiting.length > 0 && waiting.every(isReview);
const FOR_REVIEWS = "Waiting for reviews";
/** What a step whose turn has come is waiting for, before its merge. */
export const waitsFor = (step: Step) => (onReviews(against(step, "waiting")) ? FOR_REVIEWS : "Waiting on its checks");

/** Whether a review stands between a step of the chain and its merge: one that is missing or asks for a fix, or an open thread. The owner can go ahead past it. */
export const heldByReviews = (chain: Chain): boolean =>
  chain.steps.some((step) => step.mergeSha === null && step.state !== "done" && [...against(step, "failed"), ...against(step, "waiting")].some(isReview));

/**
 * `name` is how the caller names a step's pull request.
 *
 * Before the start, the whole chain is judged, the steps still waiting for
 * their turn too: a chain is ready when pressing the button would carry it
 * through as things stand. While it runs, only the steps whose turn has come
 * count, since the others can still change before theirs.
 *
 * A wait counts only before the start: the press is the owner's way past it.
 */
export function chainStatus(chain: Chain, name: (step: Step) => string, now: number = Date.now()): ChainStatus {
  const total = chain.steps.length;
  const done = chain.steps.filter((step) => step.state === "done").length;
  const waits = standingWaits(chain, now);
  const make = (state: ChainState, why: string[] = []): ChainStatus => ({ state, label: LABEL[state], why, waits, done, total });
  const left = chain.steps.filter((step) => step.state !== "done");
  if (left.length === 0) return make("done");

  if (chain.startedAt === null) {
    const unread = left.filter((step) => step.checkedAt === null);
    if (unread.length) return make("unread");
    // A step can be merged and not done before a start: someone merged it by hand.
    const no = left.filter((step) => HELD.includes(step.state) || against(step, "failed").length > 0);
    if (no.length) return make("blocked", no.map((step) => `${name(step)}: ${said(against(step, "failed")) || step.note || "failed"}`));
    const unanswered = left.filter((step) => against(step, "waiting").length > 0);
    const checks = unanswered.map((step) => `${name(step)}: ${said(against(step, "waiting"))}`);
    if (waits.length) return make("wait", checks);
    if (unanswered.length) {
      const status = make("checking", checks);
      return unanswered.every((step) => onReviews(against(step, "waiting"))) ? { ...status, label: FOR_REVIEWS } : status;
    }
    return make("ready");
  }

  const held = left.filter((step) => HELD.includes(step.state));
  if (held.length) return make("blocked", held.map((step) => `${name(step)}: ${step.note ?? "failed"}`));
  return make("running", left.filter((step) => step.state !== "pending").map((step) => doing(step, name(step))));
}

/** What a started chain is doing at a step whose turn has come. */
function doing(step: Step, name: string): string {
  if (step.state === "merging") return `${name}: merging`;
  if (step.state === "merged") return `${name}: merged. ${step.note ?? ""}`.trim();
  if (step.state === "ready") return `${name}: ready, merging next`;
  return `${name}: ${step.note ?? "waiting"}`;
}

/** The word for a step whose checks have not all answered. */
const checking = (step: Step) => (onReviews(against(step, "waiting")) ? "In review" : "Checks running");

/** Since when the chain may be behind GitHub, and when all of it will have been read again. null when nothing is owed. */
export function behind(chain: Chain): Unread | null {
  const owed = chain.steps.flatMap((step) => (step.state !== "done" && step.unread ? [step.unread] : []));
  if (owed.length === 0) return null;
  const last = owed.reduce((a, b) => (Date.parse(b.again) > Date.parse(a.again) ? b : a));
  return { ...last, since: owed.reduce((a, b) => (Date.parse(b.since) < Date.parse(a.since) ? b : a)).since };
}

/** How one step stands, for a drawing: which look it gets, a word for it, and how much of it is behind it (0 to 1). */
export type StepLook = { look: "idle" | "checking" | "ready" | "live" | "done" | "bad"; word: string; filled: number };

export function stepLook(step: Step): StepLook {
  switch (step.state) {
    case "done":
      return { look: "done", word: "Done", filled: 1 };
    case "merging":
      return { look: "live", word: "Merging", filled: 0.5 };
    case "merged":
      // The merge is behind it and the done checks are not. Today every done check is about a deploy.
      return { look: "live", word: "Deploying", filled: 0.5 };
    case "stuck":
      return { look: "bad", word: "Deploy stuck", filled: 0.5 };
    case "failed":
      return { look: "bad", word: "Failed", filled: step.mergeSha ? 0.5 : 0 };
    case "blocked":
      return { look: "bad", word: "Blocked", filled: 0 };
    case "waiting":
      return { look: "checking", word: checking(step), filled: 0 };
    case "ready":
      return { look: "ready", word: "Ready", filled: 0 };
    default:
      if (step.checkedAt === null) return { look: "idle", word: "Not read yet", filled: 0 };
      // Waiting for its turn, and it says already whether it would be held up when that comes.
      if (against(step, "failed").length) return { look: "bad", word: "Blocked", filled: 0 };
      if (against(step, "waiting").length) return { look: "checking", word: checking(step), filled: 0 };
      return { look: "idle", word: "Waits its turn", filled: 0 };
  }
}

/**
 * Why someone has to act on a step, for a place that shows its CI and its
 * open threads beside this: what those say is left out. null when that is all
 * of it, and when nobody has to act.
 */
export function whyBad(step: Step): string | null {
  if (stepLook(step).look !== "bad") return null;
  const failed = against(step, "failed");
  // Of a step that failed or got stuck the note says why. The checks it keeps can be from before its merge.
  if (step.state === "failed" || step.state === "stuck" || failed.length === 0) return step.note;
  return said(failed.filter((verdict) => !["ci", "threads"].includes(parseCheck(verdict.check).name))) || null;
}
