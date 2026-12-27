import type { CiCheck } from "./facts";
import type { Judged } from "./needs";

/**
 * The checks a chain step can declare. A step has two lists:
 *
 *   ready   what must be true before its pull request is merged
 *   done    what must be true after the merge for the step to count as done
 *
 * A check is a word, sometimes with an argument after a colon. Every check is
 * answered from facts GitHub holds; Backboard runs nothing of its own. To add
 * a kind of check, add it to KINDS and give it a verdict function below.
 *
 *   ci                  every check run and commit status on the head commit passed, and there is at least one
 *   reviewed:<login>    that login reviewed or commented, and does not ask for changes
 *   threads             no review thread is left open, and no review bot is still at work
 *   deployed            every deployment GitHub records for the merge commit succeeded
 *   deployed:<env>      the same, counting only that environment
 *
 * Two things are never declared because they always hold: a step waits for
 * the steps named in `after`, and a step is not done before its pull request
 * is merged.
 */

export type CheckState = "met" | "waiting" | "failed";

/**
 * What one check says right now. `note` is a few plain words the screen shows.
 * `turn` is set when all it waits for is a step before this one, as the step
 * itself does: it will not hold the step up once that step is done.
 */
export type Verdict = { check: string; label: string; state: CheckState; note: string; turn?: true };

export type CheckKind = "ready" | "done";

type Kind = { on: CheckKind; arg: "none" | "optional" | "required"; argName?: string };

const KINDS: Record<string, Kind> = {
  ci: { on: "ready", arg: "none" },
  reviewed: { on: "ready", arg: "required", argName: "a GitHub login" },
  threads: { on: "ready", arg: "none" },
  deployed: { on: "done", arg: "optional", argName: "an environment" },
};

/** The verdict a step carries while the steps before it are not done. It is built in, never declared. */
export const CHECK_AFTER = "after";

export const DEFAULT_READY = ["ci", "threads"];
export const DEFAULT_DONE = ["deployed"];

export class CheckError extends Error {}

export type Check = { name: string; arg: string | null };

/** "reviewed:Some-Login" to its parts. The name is lowercased; the argument is kept as written. */
export function parseCheck(text: string): Check {
  const trimmed = text.trim();
  const colon = trimmed.indexOf(":");
  const name = (colon === -1 ? trimmed : trimmed.slice(0, colon)).trim().toLowerCase();
  const arg = colon === -1 ? null : trimmed.slice(colon + 1).trim();
  return { name, arg: arg === "" ? null : arg };
}

const spell = (check: Check) => (check.arg === null ? check.name : `${check.name}:${check.arg}`);

function known(kind: CheckKind): string {
  return Object.entries(KINDS)
    .filter(([, value]) => value.on === kind)
    .map(([name, value]) => (value.arg === "none" ? name : value.arg === "required" ? `${name}:<${value.argName}>` : `${name} or ${name}:<${value.argName}>`))
    .join(", ");
}

/** Checks one declared list and returns it in a settled spelling, without repeats. */
export function normalizeChecks(kind: CheckKind, list: string[]): string[] {
  const out: string[] = [];
  for (const text of list) {
    const check = parseCheck(text);
    const found = KINDS[check.name];
    if (!found || found.on !== kind) {
      const other = found ? ` "${check.name}" is a ${found.on} check.` : "";
      throw new CheckError(`"${text}" is not a ${kind} check.${other} The ${kind} checks are: ${known(kind)}.`);
    }
    if (found.arg === "none" && check.arg !== null) {
      throw new CheckError(`The check "${check.name}" takes nothing after it.`);
    }
    if (found.arg === "required" && check.arg === null) {
      throw new CheckError(`The check "${check.name}" needs ${found.argName} after a colon, as in "${check.name}:<${found.argName}>".`);
    }
    if (check.arg !== null && check.arg.length > 100) throw new CheckError(`"${text}" is too long.`);
    const spelled = spell(check);
    if (!out.some((existing) => existing.toLowerCase() === spelled.toLowerCase())) out.push(spelled);
  }
  return out;
}

/* ---- the facts a verdict is made from --------------------------------- */

export type CiFacts = {
  total: number;
  pending: string[];
  failed: string[];
  checks: CiCheck[];
  /** The failed ones again, in the same order, with what it takes to run each once more. */
  failedRuns: FailedRun[];
  /** The apps with a check run that has not finished, as GitHub's short name for them. GitHub Actions is left out: its runs are CI. */
  busyApps: string[];
};
/** One failed check. */
export type FailedRun = {
  name: string;
  /** GitHub's number for this run of the check. null for what has none: a commit status, or a workflow that failed before it had a job. */
  id: number | null;
  startedAt: string | null;
  /** Whether GitHub can be asked to run it again: only a job of GitHub Actions, and not while its workflow is still running. */
  again: "yes" | "busy" | "no";
};
export type Review = { login: string; state: string; at?: string };
/**
 * `at` is when the deployment was made. Where it is missing, the list is taken as newest first, the way GitHub gives it.
 * `saidAt` is when GitHub was last told how it stands.
 */
export type Deployment = { environment: string; state: string; at?: string; saidAt?: string };

/** GitHub writes a bot's login as "name[bot]". People leave the ending off, so compare without it. */
export const sameLogin = (a: string, b: string) => bare(a) === bare(b);
const bare = (login: string) => login.trim().toLowerCase().replace(/\[bot\]$/, "");

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (list: string[], max = 3) =>
  list.length <= max ? list.join(", ") : `${list.slice(0, max).join(", ")} and ${list.length - max} more`;

const said = (judged: Judged[], as: Judged["as"]) => judged.filter((one) => one.as === as).map((one) => one.words);

/** `judged` are the red checks that a need names (needs.ts). The rest of them failed. */
export function ciVerdict(facts: CiFacts, judged: Judged[] = []): Verdict {
  const base = { check: "ci", label: "CI" };
  const named = judged.map((one) => one.run.name);
  const failed = [...facts.failed.filter((name) => !named.includes(name)), ...said(judged, "red")];
  if (failed.length) return { ...base, state: "failed", note: `failed: ${names(failed)}` };
  const running = facts.pending.length ? [`${facts.pending.length} of ${facts.total} still running: ${names(facts.pending)}`] : [];
  running.push(...said(judged, "again"));
  const later = said(judged, "later");
  if (running.length) return { ...base, state: "waiting", note: [...running, ...later].join(". ") };
  if (later.length) return { ...base, state: "waiting", note: later.join(". "), turn: true };
  // A commit nothing has reported on is not a passed commit: right after a push, the checks are not there yet.
  if (facts.total === 0) return { ...base, state: "waiting", note: "nothing has reported on this commit yet" };
  return { ...base, state: "met", note: `${count(facts.total, "check")} passed` };
}

/**
 * A reviewer has reviewed once they have left a review or a comment on the
 * pull request. Review bots do not always write a formal review, so a comment
 * counts. A review that asks for changes blocks until a later one replaces it.
 */
export function reviewedVerdict(check: string, login: string, reviews: Review[], commenters: string[]): Verdict {
  const base = { check, label: `Reviewed by ${login}` };
  const theirs = reviews.filter((review) => sameLogin(review.login, login));
  // "COMMENTED" says nothing about approval, so the last review that took a side is the one that stands.
  const stand = theirs.filter((review) => ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)).pop();
  if (stand?.state === "CHANGES_REQUESTED") return { ...base, state: "failed", note: "asked for changes" };
  if (stand?.state === "APPROVED") return { ...base, state: "met", note: "approved" };
  if (theirs.length) return { ...base, state: "met", note: "reviewed" };
  if (commenters.some((commenter) => sameLogin(commenter, login))) return { ...base, state: "met", note: "commented" };
  return { ...base, state: "waiting", note: "no review yet" };
}

/**
 * An open thread needs someone to act, so it blocks. With none open, a review
 * bot still at work (`reviewing`) can open one any moment, so that waits.
 */
export function threadsVerdict(open: number, reviewing: string[]): Verdict {
  const base = { check: "threads", label: "Review threads" };
  if (open > 0) return { ...base, state: "failed", note: `${open} open` };
  if (reviewing.length) return { ...base, state: "waiting", note: `none yet, ${names(reviewing)} still reviewing` };
  return { ...base, state: "met", note: "none open" };
}

/** The deployments a check counts: the newest in each environment, or in the one it names. */
function countedDeployments(environment: string | null, deployments: Deployment[]): Deployment[] {
  // A commit can be deployed to one environment more than once (a redeploy after a failure). The newest stands.
  const newest = new Map<string, Deployment>();
  for (const deployment of deployments) {
    const key = deployment.environment.trim().toLowerCase();
    const seen = newest.get(key);
    if (!seen || (deployment.at !== undefined && seen.at !== undefined && deployment.at > seen.at)) newest.set(key, deployment);
  }
  return [...newest.entries()]
    .filter(([key]) => environment === null || key === environment.trim().toLowerCase())
    .map(([, deployment]) => deployment);
}

const deployFailed = (deployment: Deployment) => deployment.state === "failure" || deployment.state === "error";
// "inactive" is what a deployment becomes once a later one replaces it: it did go live.
const deployLive = (deployment: Deployment) => deployment.state === "success" || deployment.state === "inactive";

export function deployedVerdict(check: string, environment: string | null, deployments: Deployment[]): Verdict {
  const base = { check, label: environment ? `Deploy to ${environment}` : "Deploy" };
  const counted = countedDeployments(environment, deployments);
  if (counted.length === 0) {
    return { ...base, state: "waiting", note: environment ? "GitHub has no deployment there for the merge commit yet" : "GitHub has no deployment for the merge commit yet" };
  }
  const where = (list: Deployment[]) => names([...new Set(list.map((deployment) => deployment.environment))]);
  const bad = counted.filter(deployFailed);
  if (bad.length) return { ...base, state: "failed", note: `failed in ${where(bad)}` };
  const live = counted.filter(deployLive);
  if (live.length === counted.length) return { ...base, state: "met", note: `live in ${where(counted)}` };
  const running = counted.filter((deployment) => !live.includes(deployment));
  return { ...base, state: "waiting", note: `in progress in ${where(running)}` };
}

/**
 * Since when a deploy that has not finished has been silent: the last thing
 * GitHub was told of it, or the merge when it was told nothing. With more than
 * one still running, the one that has been silent longest says it.
 */
export function silentSince(environment: string | null, deployments: Deployment[], mergedAt: string): string {
  const running = countedDeployments(environment, deployments).filter((deployment) => !deployLive(deployment) && !deployFailed(deployment));
  const said = running.map((deployment) => later(deployment.saidAt ?? deployment.at ?? mergedAt, mergedAt));
  return said.length ? said.reduce(earlier) : mergedAt;
}

const earlier = (a: string, b: string) => (Date.parse(a) <= Date.parse(b) ? a : b);
const later = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);

/** The name the screen gives a declared check, before or after it has been read. */
export function checkLabel(text: string): string {
  const check = parseCheck(text);
  if (check.name === "ci") return "CI";
  if (check.name === "threads") return "Review threads";
  if (check.name === "reviewed") return `Reviewed by ${check.arg ?? "?"}`;
  if (check.name === "deployed") return check.arg ? `Deploy to ${check.arg}` : "Deploy";
  return text;
}
