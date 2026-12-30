import type { FailedRun } from "./checks";
import type { CiCheck } from "./facts";
import { UserError } from "./user-error";
import { MAX_WHY, reach } from "./waits";

/**
 * A check that cannot pass before another step of the chain is done: a service's
 * contract is compared with a registry that another step has yet to bring it to,
 * say. Its red says nothing against the pull request until then. The thread that
 * declares the chain says so on the step, in `needs`, with the reason, and
 * Backboard goes by it:
 *
 *   until the other step is done, the red check waits for it, as the step does
 *   once it is done, Backboard has GitHub run the check again, once
 *   a red from after that is a failure like any other, and so is every red
 *   check that no need names
 *
 * Whether a red is from before or after is read off GitHub's times, so nothing
 * has to be watched in between.
 */
export type Need = {
  /** The name of the check, as GitHub shows it on the pull request. */
  check: string;
  /** The key of the step that has to be done first. */
  step: string;
  /** Why the check cannot pass before. */
  why: string;
};

export type NeedInput = { check?: string; step?: string; why?: string };

/** A check that Backboard had run again. */
export type Rerun = {
  check: string;
  /** The commit it was red on. */
  sha: string;
  /** The red run. The new one has a number of its own. */
  id: number;
  at: string;
};

export const MAX_NEEDS = 10;
const MAX_CHECK = 100;
/** How long GitHub may take to show the new run. After that the old one may be run again once more. */
const SHOWS_WITHIN_MS = 5 * 60_000;
/** How often one check is run again on one commit. Once is the rule; this only bounds what a clock that is off could do. */
const MAX_RERUNS = 3;

const plain = (text: string) => text.replace(/\s+/g, " ").trim();
/** Whether two spellings name one check. */
export const sameCheck = (a: string, b: string) => plain(a).toLowerCase() === plain(b).toLowerCase();

type Before = { key: string; after: string[] };

/** Checks what a step declares in `needs` and settles its spelling. `steps` are all steps of the chain. Throws UserError with what to fix. */
export function checkNeeds(step: Before & { ready: string[] }, inputs: NeedInput[], steps: (Before & { wait?: unknown })[]): Need[] {
  if (inputs.length > MAX_NEEDS) throw new UserError(`Step "${step.key}" has ${inputs.length} needs, and it holds at most ${MAX_NEEDS}.`);
  if (inputs.length && !step.ready.includes("ci")) {
    throw new UserError(`Step "${step.key}" says what a check needs, and "ci" is not in its ready, so no check of it is waited for.`);
  }
  const before = reach(step.after, (key) => steps.find((other) => other.key === key)?.after ?? []);
  const out: Need[] = [];
  for (const input of inputs) {
    const check = plain(input.check ?? "");
    const key = (input.step ?? "").trim().toLowerCase();
    const why = plain(input.why ?? "");
    if (!check || check.length > MAX_CHECK) throw new UserError(`Step "${step.key}": a need names its check as GitHub shows it on the pull request, in at most ${MAX_CHECK} characters.`);
    const other = steps.find((one) => one.key === key);
    if (!other || other.wait !== undefined) {
      throw new UserError(`Step "${step.key}": the check "${check}" needs "${input.step ?? ""}", and there is no pull request of this chain with that key.`);
    }
    if (!before.has(key) || key === step.key) {
      throw new UserError(`Step "${step.key}": its check "${check}" needs "${key}", so the step has to come after "${key}". Name that in its after.`);
    }
    if (!why) throw new UserError(`Step "${step.key}": the need of "${check}" has no why. Say in a sentence why it cannot pass before "${key}" is done.`);
    if (why.length > MAX_WHY) throw new UserError(`Step "${step.key}": the why of "${check}" is ${why.length} characters, and it holds at most ${MAX_WHY}.`);
    if (out.some((need) => sameCheck(need.check, check) && need.step === key)) throw new UserError(`Step "${step.key}" says twice that "${check}" needs "${key}".`);
    out.push({ check, step: key, why });
  }
  return out;
}

/* ---- what a red check comes to ---------------------------------------- */

/** A step that a check may need, as it stands now. */
export type Standing = { name: string; doneAt: string | null };

/** What a red check that a need names comes to. */
export type Judged = {
  run: FailedRun;
  /**
   * later   it waits for a step that is not done
   * again   it is from before that step was done, and is run again
   * red     it failed, and that step is no reason
   */
  as: "later" | "again" | "red";
  /** Whether GitHub is to be asked for the new run now. */
  ask: boolean;
  /** What the screen says of it. It starts with the name of the check. */
  words: string;
};

const and = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** What each red check on commit `sha` comes to that a need of the step names. The others are not here: they failed. */
export function judge(
  { needs, reruns }: { needs: Need[]; reruns: Rerun[] },
  sha: string,
  failed: FailedRun[],
  steps: Map<string, Standing>,
  now: number,
): Judged[] {
  return failed.flatMap((run): Judged[] => {
    const keys = needs.filter((need) => sameCheck(need.check, run.name)).map((need) => need.step);
    if (keys.length === 0) return [];
    const others = keys.flatMap((key) => steps.get(key) ?? []);
    const left = others.filter((other) => other.doneAt === null);
    if (left.length) {
      const then = run.again === "no" ? "and someone has to run it again then" : "and is run again then";
      return [{ run, as: "later", ask: false, words: `${run.name} waits for ${and(left.map((other) => other.name))}, ${then}` }];
    }

    const done = `${and(others.map((other) => other.name))} ${others.length === 1 ? "is" : "are"} done`;
    const again = (ask: boolean, words = `${run.name} is run again, now that ${done}`): Judged[] => [{ run, as: "again", ask, words }];
    const red = (words: string): Judged[] => [{ run, as: "red", ask: false, words: `${run.name}, ${words}` }];

    const before = reruns.filter((rerun) => rerun.sha === sha && sameCheck(rerun.check, run.name));
    const asked = before.filter((rerun) => rerun.id === run.id).at(-1);
    if (asked && now - Date.parse(asked.at) < SHOWS_WITHIN_MS) return again(false);
    const doneAt = Math.max(...others.map((other) => Date.parse(other.doneAt!)));
    const from = run.startedAt === null ? null : Date.parse(run.startedAt);
    if ((from !== null && from >= doneAt) || before.length >= MAX_RERUNS) return red(`though ${done}`);
    if (run.again === "busy") return again(false, `${run.name} is run again once the rest of its workflow has finished`);
    if (run.again === "no" || run.id === null) return red(`from before ${done}. Run it again where it runs: Backboard can do that only for GitHub Actions`);
    return again(true);
  });
}

/** The same, for a check that GitHub would not run again. */
export const refused = (one: Judged, message: string): Judged => ({ ...one, as: "red", ask: false, words: `${one.run.name}, and GitHub would not run it again: ${message}` });

/**
 * The checks of a commit as the screen lists them: one that waits for another step, or is run again, is not shown as failed.
 * `judged` is in the order of the checks, which is what tells two of one name apart.
 */
export function asJudged(checks: CiCheck[], judged: Judged[]): CiCheck[] {
  const left = [...judged];
  return checks.map((check) => {
    const at = check.state === "failed" ? left.findIndex((one) => one.run.name === check.name) : -1;
    const one = at === -1 ? undefined : left.splice(at, 1)[0];
    if (!one || one.as === "red") return check;
    return { ...check, state: one.as === "later" ? "later" : "running" };
  });
}
