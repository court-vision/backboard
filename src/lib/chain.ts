import { isDeepStrictEqual } from "node:util";

import { CHAIN_ON_YOU_PREFIX } from "./asks";
import {
  CHECK_AFTER,
  CheckError,
  ciVerdict,
  count,
  DEFAULT_DONE,
  DEFAULT_READY,
  deployedVerdict,
  normalizeChecks,
  parseCheck,
  silentSince,
  threadsVerdict,
  type CiFacts,
  type Review,
  type Verdict,
} from "./checks";
import type { Db, Sql } from "./db";
import { onlyCommented, reviewersOf, reviewingBots, type PullFacts, type Reaction, type Thread } from "./facts";
import { GitHubError, GitHubLimit, type GitHub, type Pull } from "./github";
import { later } from "./later";
import { announce } from "./live";
import { asJudged, checkNeeds, judge, refused, type Judged, type Need, type NeedInput, type Rerun, type Standing } from "./needs";
import { checkReviews, quietly, quietBots, reviewVerdict, unaskedVerdict, wantsRuns, wentPast, type AppRun, type ReviewAsk, type ReviewAskInput, type Seen } from "./reviews";
import { UserError } from "./store";
import { summaryOf } from "./summary";
import { chainMayBeDone, checkWait, reach, readWaits, toWait, WAITS_SQL, type DeclaredWait, type Wait, type WaitInput, type WaitRecord } from "./waits";

/**
 * A row's merge chain: a small graph of steps. Each step merges one pull
 * request. It waits for the steps named in `after`, merges once its ready
 * checks pass, and counts as done once its done checks pass.
 *
 * A thread declares the chain. The owner starts it from the screen. After
 * that `advance` is called when GitHub reports something (a webhook) or when
 * the owner presses a button. It reads the facts again and merges whatever
 * became ready. Where the chain stands is kept in the table, so a restart
 * loses nothing.
 *
 * Between them a chain can have waits (waits.ts), which merge nothing and hold
 * nothing: they tell the owner to hold off, and why.
 *
 * A step can say that one of its checks cannot pass before another step is
 * done (needs.ts). That check is then no failure until then, and is run again
 * once it is.
 *
 * It can say which reviews its pull request needs (reviews.ts). Those are
 * ready checks like the others.
 *
 * Two things make no report. One is a deploy that never finishes, or one
 * GitHub is never told of. So a step that waits for its deploy has a time
 * (`dueAt`) by which it should have been heard of. Then GitHub is asked once,
 * and a deploy that is still silent is put on the owner. The other is that
 * GitHub can be read again after it could not be: the report that had the step
 * read is gone by then. So such a step has a time as well (`unread`), the one
 * GitHub gave when its limit was used up. Each time is one timer (`watchSteps`).
 */

export type StepState =
  | "pending" // waits for the steps before it
  | "waiting" // a ready check has not passed yet and will by itself
  | "blocked" // a ready check says no; someone has to act
  | "ready" // every ready check passed; merges once the chain is started
  | "merging"
  | "merged" // merged; a done check has not passed yet
  | "stuck" // merged, and its deploy has been silent for too long; a late report still moves it on
  | "done"
  | "failed"; // the merge was refused, a done check failed, or the pull request is gone

export type MergeMethod = "merge" | "squash" | "rebase";

/** GitHub was asked about a step and could not be read, and nobody has to do anything about that. */
export type Unread = {
  since: string;
  /** When it is asked again. */
  again: string;
  /** Whether it was asked for more than it allows. */
  limit: boolean;
  /** When a read of the step last failed. A read that began before then may not know what that one was for. */
  last: string;
  /** How long it is left alone after the last failure, in milliseconds. 0 when GitHub named the time itself. */
  wait: number;
};

export type Step = {
  rowId: string;
  key: string;
  position: number;
  repo: string;
  pr: number;
  /** The steps that have to be done before this one merges. */
  after: string[];
  /** The waits it comes after. They hold nothing. */
  waits: string[];
  ready: string[];
  /** The checks that cannot pass before another step is done. */
  needs: Need[];
  /** Those of them that Backboard had run again. */
  reruns: Rerun[];
  /** The reviews it needs before the merge. Empty when it needs none, null when nobody has said. */
  reviews: ReviewAsk[] | null;
  done: string[];
  method: MergeMethod;
  /** The plan step the pull request belongs to, in the words of that line of the row's plan. A thread says it. */
  plan: string | null;
  /** The pull request's title, as GitHub gave it the last time the step was read. */
  title: string | null;
  /**
   * What the pull request changes: the first paragraph of its description, as
   * GitHub gave it the last time the step was read. Nobody writes it here, so
   * it cannot fall behind the pull request.
   */
  summary: string | null;
  state: StepState;
  /** Why the step stands where it does, in a line. */
  note: string | null;
  /** What each check said the last time GitHub was read. */
  checks: Verdict[];
  /** What the screen says of the pull request beside its checks. null until GitHub has been read for it. */
  facts: PullFacts | null;
  headSha: string | null;
  mergeSha: string | null;
  checkedAt: string | null;
  /** On a merged step that waits for its deploy: when the deploy will have been silent for too long. */
  dueAt: string | null;
  /** Set while what is kept of the step may be behind, because GitHub could not be read since. */
  unread: Unread | null;
  /** Goes up on every write of what was read of the step. */
  seq: number;
};

export type Chain = {
  rowId: string;
  startedAt: string | null;
  startedBy: string | null;
  /** When the owner chose to go ahead past the reviews as they stood then. It lasts as long as the start does. */
  waivedAt: string | null;
  steps: Step[];
  waits: Wait[];
};

/** A step as a thread declares it: a pull request to merge, or a wait. */
export type StepInput = {
  key?: string;
  /** "owner/repo#123", or the pull request's URL. */
  pr?: string;
  wait?: WaitInput;
  after?: string[];
  ready?: string[];
  needs?: NeedInput[];
  reviews?: ReviewAskInput[];
  done?: string[];
  method?: string;
  plan?: string;
};

export const MAX_STEPS = 30;
/** `plan` is one line of the row's plan. Longer than this is a write-up, and that belongs in the doc. */
export const MAX_PLAN = 200;
const KEY_SHAPE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const METHODS: MergeMethod[] = ["merge", "squash", "rebase"];
const ON_YOU_PREFIX = CHAIN_ON_YOU_PREFIX;
// A step stays "merging" only for the length of one call to GitHub. If the process died in between,
// the claim is given up after this long so the step can be looked at again.
const MERGE_CLAIM_SECONDS = 120;
const DEPLOY_MINUTES = 15;

/** How many minutes a deploy may be silent before its step is stuck. The host can set it, since only the host knows how long its deploys take. */
export function deployMinutes(env: Record<string, string | undefined> = process.env): number {
  const set = Number(env.BACKBOARD_DEPLOY_MINUTES);
  return Number.isFinite(set) && set > 0 ? set : DEPLOY_MINUTES;
}
const dueFrom = (since: number) => new Date(since + deployMinutes() * 60_000).toISOString();

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// How long a step is left alone when it is still due right after the chain was looked at, because another call is merging it, say.
const STILL_DUE_MS = 10_000;

/**
 * What a read that failed leaves on a step, or null when only somebody's doing
 * can mend it, such as a new token. GitHub mostly says until when its limit is
 * used up. Otherwise it is asked again after a minute, and then after twice as
 * long each time, up to an hour.
 */
function unreadBy({ unread }: Pick<Step, "unread">, error: GitHubError, now = Date.now()): Unread | null {
  if (!error.passes) return null;
  const last = new Date(now).toISOString();
  // It is asked again soon enough already.
  if (unread && Date.parse(unread.again) > now) return { ...unread, last };
  const since = unread?.since ?? last;
  const limit = error instanceof GitHubLimit;
  if (limit && error.until !== null && error.until > now) return { since, again: new Date(error.until).toISOString(), limit, last, wait: 0 };
  const wait = Math.min(Math.max(2 * (unread?.wait ?? 0), MINUTE_MS), HOUR_MS);
  return { since, again: new Date(now + wait).toISOString(), limit, last, wait };
}

/** What the screen shows of it. */
const owed = (unread: Unread | null | undefined) => (unread ? [unread.since, unread.again, unread.limit] : null);

/**
 * What a read that began at `began` leaves in the column `unread`, when it would
 * write `next`. If another read has failed since, what that one was for may not
 * be in this one, so its mark stays and the step is read once more.
 */
const unreadSql = (next: string, began: string) => `case when (unread->>'last')::timestamptz >= ${began}::timestamptz then unread else ${next} end`;

type StepRecord = {
  row_id: string;
  key: string;
  position: number;
  repo: string;
  pr: number;
  after: unknown;
  waits: unknown;
  ready: unknown;
  needs: unknown;
  reruns: unknown;
  reviews: unknown;
  done: unknown;
  method: string;
  plan: string | null;
  title: string | null;
  summary: string | null;
  state: string;
  note: string | null;
  checks: unknown;
  facts: unknown;
  head_sha: string | null;
  merge_sha: string | null;
  checked_at: Date | string | null;
  due_at: Date | string | null;
  unread: unknown;
  seq: number;
};

const list = <T>(value: unknown): T[] => {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? (parsed as T[]) : [];
};

function toStep(r: StepRecord): Step {
  const facts = typeof r.facts === "string" ? JSON.parse(r.facts) : r.facts;
  const unread = typeof r.unread === "string" ? JSON.parse(r.unread) : r.unread;
  return {
    rowId: r.row_id,
    key: r.key,
    position: Number(r.position),
    repo: r.repo,
    pr: Number(r.pr),
    after: list<string>(r.after),
    waits: list<string>(r.waits),
    ready: list<string>(r.ready),
    needs: list<Need>(r.needs),
    reruns: list<Rerun>(r.reruns),
    reviews: r.reviews === null ? null : list<ReviewAsk>(r.reviews),
    done: list<string>(r.done),
    method: (METHODS as string[]).includes(r.method) ? (r.method as MergeMethod) : "merge",
    plan: r.plan ?? null,
    title: r.title ?? null,
    summary: r.summary ?? null,
    state: r.state as StepState,
    note: r.note,
    checks: list<Verdict>(r.checks),
    facts: facts && typeof facts === "object" ? (facts as PullFacts) : null,
    headSha: r.head_sha,
    mergeSha: r.merge_sha,
    checkedAt: r.checked_at === null ? null : new Date(r.checked_at).toISOString(),
    dueAt: r.due_at === null ? null : new Date(r.due_at).toISOString(),
    unread: (unread ?? null) as Unread | null,
    seq: Number(r.seq),
  };
}

export const prName = (step: { repo: string; pr: number }) => `${step.repo}#${step.pr}`;
export type Namer = (step: { repo: string; pr: number }) => string;

/**
 * How the screen names the pull requests of `steps`. When all of them are in one owner's
 * repositories, the owner's name says nothing and is left off: `features#27`, not
 * `court-vision/features#27`. The link still goes to the full address.
 */
export function namer(steps: Step[]): Namer {
  const owners = new Set(steps.map((step) => step.repo.split("/")[0]));
  return owners.size === 1 ? (step) => prName(step).slice(prName(step).indexOf("/") + 1) : prName;
}

export const prUrl = (step: { repo: string; pr: number }) => `https://github.com/${step.repo}/pull/${step.pr}`;

/** A pull request as people name it: its repository and its number. */
export type PrName = Pick<Step, "repo" | "pr">;

const PR_NAME = /^([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)#(\d{1,9})$/;
const PR_URL = /^https?:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/i;
const toPrName = (match: RegExpExecArray | null): PrName | null => (match && Number(match[2]) > 0 ? { repo: match[1], pr: Number(match[2]) } : null);

/** The pull request an address leads to, or to a page of, or null when it leads somewhere else. */
export const prAt = (url: string): PrName | null => toPrName(PR_URL.exec(url.trim()));

/** "owner/repo#123" or a pull request URL, to its parts. */
export function parsePr(text: string): PrName {
  const found = toPrName(PR_NAME.exec(text.trim())) ?? prAt(text);
  if (!found) throw new UserError(`"${text}" is not a pull request. Write it as owner/repo#123, or give its GitHub URL.`);
  return found;
}

/**
 * The steps so that every step comes after the steps it waits for. Declaring
 * a loop, or waiting for a step that is not there, is the caller's mistake.
 */
export function inOrder<T extends { key: string; after: string[] }>(steps: T[]): T[] {
  const out: T[] = [];
  const placed = new Set<string>();
  let left = steps;
  while (left.length) {
    const next = left.filter((step) => step.after.every((key) => placed.has(key)));
    if (next.length === 0) {
      throw new UserError(
        `The steps ${left.map((step) => `"${step.key}"`).join(", ")} wait for each other in a loop, so none of them could ever start.`,
      );
    }
    for (const step of next) {
      out.push(step);
      placed.add(step.key);
    }
    left = left.filter((step) => !placed.has(step.key));
  }
  return out;
}

/** A step as it was declared. Its `after` names pull requests and waits alike. */
type DeclaredPull = Pick<Step, "key" | "repo" | "pr" | "after" | "ready" | "needs" | "reviews" | "done" | "method" | "plan">;
type Declared = DeclaredPull | { key: string; after: string[]; wait: DeclaredWait };

/** A line of words as it is kept: on one line, or null when there is nothing in it. */
function words(key: string, name: string, value: string | undefined, max: number): string | null {
  const line = (value ?? "").replace(/\s+/g, " ").trim();
  if (line.length > max) {
    throw new UserError(`Step "${key}": ${name} is ${line.length} characters, and it holds at most ${max}. Keep it to a line; the rest belongs in the row's doc.`);
  }
  return line || null;
}

/** Checks a declared chain and settles its spelling. Throws UserError with what to fix. */
export function checkSteps(inputs: StepInput[]): Declared[] {
  if (inputs.length > MAX_STEPS) throw new UserError(`A chain holds at most ${MAX_STEPS} steps.`);
  const steps: Declared[] = [];
  const needs = new Map<string, NeedInput[]>();
  const add = (key: string, step: Declared) => {
    if (!KEY_SHAPE.test(key)) {
      throw new UserError(`"${key}" cannot be a step's key. Use lowercase letters, digits, dots, hyphens and underscores.`);
    }
    if (steps.some((other) => other.key === key)) throw new UserError(`Two steps have the key "${key}". Give each step its own.`);
    steps.push(step);
  };
  for (const input of inputs) {
    const after = [...new Set((input.after ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean))];
    if ((input.pr === undefined) === (input.wait === undefined)) {
      throw new UserError(`${input.key ? `Step "${input.key}"` : "A step"} has ${input.pr === undefined ? "neither pr nor wait" : "both pr and wait"}. A step is a pull request to merge (pr) or something to hold off for (wait).`);
    }
    if (input.wait !== undefined) {
      const key = input.key?.trim().toLowerCase();
      if (!key) throw new UserError("A wait needs a key, so that the steps it comes before can name it in after.");
      if (input.ready ?? input.needs ?? input.reviews ?? input.done ?? input.method ?? input.plan) {
        throw new UserError(`Wait "${key}" has ready, needs, reviews, done, method or plan. Those are a pull request's: a wait merges nothing.`);
      }
      add(key, { key, after, wait: checkWait(key, input.wait) });
      continue;
    }
    const { repo, pr } = parsePr(input.pr!);
    const key = (input.key?.trim() || `${repo.split("/")[1]}-${pr}`).toLowerCase();
    if (steps.some((step) => "pr" in step && step.repo.toLowerCase() === repo.toLowerCase() && step.pr === pr)) {
      throw new UserError(`${repo}#${pr} is in the chain twice.`);
    }
    const method = (input.method ?? "merge").trim().toLowerCase();
    if (!(METHODS as string[]).includes(method)) {
      throw new UserError(`"${input.method}" is not a way to merge. Use merge, squash or rebase.`);
    }
    let ready: string[];
    let done: string[];
    try {
      ready = normalizeChecks("ready", input.ready ?? DEFAULT_READY);
      done = normalizeChecks("done", input.done ?? DEFAULT_DONE);
    } catch (error) {
      if (error instanceof CheckError) throw new UserError(`Step "${key}": ${error.message}`);
      throw error;
    }
    const plan = words(key, "plan", input.plan, MAX_PLAN);
    const reviews = input.reviews === undefined ? null : checkReviews(key, input.reviews);
    // What its checks need is settled below, once every step is known.
    add(key, { key, repo, pr, after, ready, needs: [], reviews, done, method: method as MergeMethod, plan });
    needs.set(key, input.needs ?? []);
  }
  for (const step of steps) {
    for (const name of step.after) {
      if (name === step.key) throw new UserError(`Step "${step.key}" waits for itself.`);
      if (!steps.some((other) => other.key === name)) {
        throw new UserError(`Step "${step.key}" waits for "${name}", and there is no step with that key. The keys are: ${steps.map((s) => s.key).join(", ")}.`);
      }
    }
  }
  inOrder(steps);
  for (const step of steps) if ("pr" in step) step.needs = checkNeeds(step, needs.get(step.key) ?? [], steps);
  for (const step of steps) {
    if ("wait" in step && !steps.some((other) => other.after.includes(step.key))) {
      throw new UserError(`No step comes after the wait "${step.key}", so it would say nothing. Name it in the after of each step the owner should hold off merging.`);
    }
  }
  return steps;
}

/**
 * The pull requests that have to be done before a step, and the waits it
 * comes after. A wait holds nothing, so the step goes by the pull requests on
 * the far side of it.
 */
function comesAfter(step: Declared, all: Declared[]): { after: string[]; waits: string[] } {
  const waits = new Map(all.filter((other) => "wait" in other).map((wait) => [wait.key, wait]));
  const before = reach(step.after, (key) => waits.get(key)?.after ?? []);
  return {
    after: all.filter((other) => before.has(other.key) && !waits.has(other.key)).map((other) => other.key),
    waits: all.filter((other) => step.after.includes(other.key) && waits.has(other.key)).map((other) => other.key),
  };
}

async function stepsOf(sql: Sql, rowId: string): Promise<Step[]> {
  const records = await sql.query<StepRecord>(`select * from chain_steps where row_id = $1 order by position, key`, [rowId]);
  return records.map(toStep);
}

type StartRecord = { chain_started_at: Date | string | null; chain_started_by: string | null };

type ChainRecord = StartRecord & { chain_waived_at: Date | string | null; id: string; steps: StepRecord[]; waits: WaitRecord[] | null };

/** Every chain, each in one record: a chain that is declared again meanwhile is read as it was or as it is, never half of each. */
const CHAINS_SQL = `
  select r.id, r.chain_started_at, r.chain_started_by, r.chain_waived_at,
         (select json_agg(s order by s.position, s.key) from chain_steps s where s.row_id = r.id) as steps,
         (select json_agg(w order by w.position, w.key) from (${WAITS_SQL}) w where w.row_id = r.id) as waits
    from rows r
   where exists (select 1 from chain_steps s where s.row_id = r.id)`;

const toChain = (r: ChainRecord): Chain => ({
  rowId: r.id,
  startedAt: r.chain_started_at ? new Date(r.chain_started_at).toISOString() : null,
  startedBy: r.chain_started_by,
  waivedAt: r.chain_waived_at ? new Date(r.chain_waived_at).toISOString() : null,
  steps: r.steps.map(toStep),
  waits: (r.waits ?? []).map(toWait),
});

/** A row's chain, or null when the row has none. */
export async function readChain(db: Sql, rowId: string): Promise<Chain | null> {
  const [record] = await db.query<ChainRecord>(`${CHAINS_SQL} and r.id = $1`, [rowId]);
  return record ? toChain(record) : null;
}

/** Every row's chain, by the row's id. For the list of rows, which says where each one stands. */
export async function readChains(db: Sql): Promise<Map<string, Chain>> {
  const records = await db.query<ChainRecord>(CHAINS_SQL);
  return new Map(records.map((record) => [record.id, toChain(record)]));
}

/**
 * The step that merges a pull request, with the row its chain is on. When more
 * than one chain has it, the one GitHub was read for last. null when none has
 * it, or GitHub has yet to be read for it.
 */
export async function stepOf(db: Sql, { repo, pr }: PrName): Promise<{ step: Step; row: { id: string; title: string } } | null> {
  const [record] = await db.query<StepRecord & { row_title: string }>(
    `select s.*, r.title as row_title
       from chain_steps s join rows r on r.id = s.row_id
      where lower(s.repo) = lower($1) and s.pr = $2 and s.checked_at is not null
      order by s.checked_at desc limit 1`,
    [repo, pr],
  );
  return record ? { step: toStep(record), row: { id: record.row_id, title: record.row_title } } : null;
}

async function lockRow(sql: Sql, rowId: string): Promise<StartRecord & { on_you: unknown }> {
  const [row] = await sql.query<StartRecord & { on_you: unknown }>(
    `select chain_started_at, chain_started_by, on_you from rows where id = $1 for update`,
    [rowId],
  );
  if (!row) throw new UserError(`The row "${rowId}" does not exist. Call tree to see the rows.`);
  return row;
}

const REOPENED_NOTE = "its done checks changed: press Check again to read them";

const sameChecks = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/**
 * Declares a row's chain, replacing the one it had. An empty list removes it.
 * A step that names the same pull request under the same key keeps where it
 * stood, except that a done step whose done checks changed is only merged
 * again. A chain the owner had started is stopped: the owner's press covered
 * the chain as it was, so a changed chain waits for a new one.
 *
 * A wait declared again under the same key keeps what has already happened
 * for the same row's chain and the same event.
 */
export async function declareChain(
  db: Db,
  input: { row: string; steps: StepInput[]; by?: string | null },
): Promise<{ chain: Chain | null; stopped: boolean }> {
  const declared = checkSteps(input.steps);
  const by = input.by?.trim() || null;
  // This chain may be done as it is declared, and so may the ones it waits for.
  const mayBeDone = [...new Set([input.row, ...declared.flatMap((step) => ("wait" in step && step.wait.chain ? [step.wait.chain] : []))])];
  const { chain, stopped, waiting } = await db.tx(async (sql) => {
    // Their rows are locked too, so that one that ends now either is seen here or sees these waits.
    await sql.query(`select id from rows where id = any($1::text[]) order by id for update`, [mayBeDone]);
    const row = await lockRow(sql, input.row);
    const before = new Map((await stepsOf(sql, input.row)).map((step) => [step.key, step]));
    const running = row.chain_started_at !== null && [...before.values()].some((step) => step.state !== "done");
    const waitsBefore = new Map((await readWaits(sql, input.row)).map((wait) => [wait.key, wait]));
    await sql.query(`delete from chain_steps where row_id = $1`, [input.row]);
    await sql.query(`delete from chain_waits where row_id = $1`, [input.row]);
    let position = 0;
    for (const step of declared) {
      position += 1;
      if ("wait" in step) {
        await insertWait(sql, input.row, position, step, waitsBefore.get(step.key));
        continue;
      }
      const { after, waits } = comesAfter(step, declared);
      const old = before.get(step.key);
      const same = old !== undefined && old.repo.toLowerCase() === step.repo.toLowerCase() && old.pr === step.pr;
      // "done" was said by the done checks the step had. If they are not the ones it has now, the
      // step is merged and no more than that, until the new ones are read.
      const reopened = same && old.state === "done" && !sameChecks(old.done, step.done);
      // A step that was mid-merge is read again from GitHub the next time the chain is looked at.
      const state: StepState = !same ? "pending" : reopened ? "merged" : old.state === "merging" ? "pending" : old.state;
      await sql.query(
        `insert into chain_steps (row_id, key, position, repo, pr, after, ready, done, method, state, note, checks, head_sha, merge_sha, checked_at, plan, title, summary, facts, due_at, waits, needs, reruns, reviews, unread)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, $18, $19::jsonb, $20, $21::jsonb, $22::jsonb, $23::jsonb, $24::jsonb, $25::jsonb)`,
        [
          input.row,
          step.key,
          position,
          step.repo,
          step.pr,
          JSON.stringify(after),
          JSON.stringify(step.ready),
          JSON.stringify(step.done),
          step.method,
          state,
          reopened ? REOPENED_NOTE : same ? old.note : null,
          JSON.stringify(same ? old.checks : []),
          same ? old.headSha : null,
          same ? old.mergeSha : null,
          same ? old.checkedAt : null,
          step.plan,
          // The pull request's own words stay with it; the next read brings them up to date.
          same ? old.title : null,
          same ? old.summary : null,
          same && old.facts ? JSON.stringify(old.facts) : null,
          reopened ? dueFrom(Date.now()) : same ? old.dueAt : null,
          JSON.stringify(waits),
          JSON.stringify(step.needs),
          JSON.stringify(same ? old.reruns : []),
          step.reviews && JSON.stringify(step.reviews),
          same && old.unread ? JSON.stringify(old.unread) : null,
        ],
      );
    }
    const kept = list<string>(row.on_you).filter((line) => !String(line).startsWith(ON_YOU_PREFIX));
    await sql.query(
      `update rows set chain_started_at = null, chain_started_by = null, chain_waived_at = null, on_you = $2::jsonb,
              updated_at = now(), updated_by = coalesce($3, updated_by)
        where id = $1`,
      [input.row, JSON.stringify(kept), by],
    );
    const waiting: string[] = [];
    for (const id of mayBeDone) waiting.push(...(await chainMayBeDone(sql, id)));
    return { chain: await readChain(sql, input.row), stopped: running, waiting };
  });
  for (const rowId of new Set([input.row, ...waiting])) announce(rowId);
  return { chain, stopped };
}

async function insertWait(sql: Sql, rowId: string, position: number, { key, after, wait }: Extract<Declared, { wait: DeclaredWait }>, old: Wait | undefined): Promise<void> {
  if (wait.chain === rowId) throw new UserError(`Wait "${key}" is for the chain it is in. For a step of this chain, name that step in after.`);
  if (wait.chain && (await sql.query(`select 1 from rows where id = $1`, [wait.chain])).length === 0) {
    throw new UserError(`Wait "${key}" is for the merge chain of "${wait.chain}", and there is no such row. Call tree to see the rows.`);
  }
  const sameChain = old !== undefined && old.chain?.rowId === wait.chain;
  const happened = wait.happened ?? (old?.event === wait.event && old?.eventAt != null);
  await sql.query(
    `insert into chain_waits (row_id, key, position, after, why, from_at, on_row, on_row_done_at, event, event_at)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10)`,
    [
      rowId,
      key,
      position,
      JSON.stringify(after),
      wait.why,
      wait.from,
      wait.chain,
      sameChain ? old.chainDoneAt : null,
      wait.event,
      !happened ? null : old?.event === wait.event && old?.eventAt ? old.eventAt : new Date().toISOString(),
    ],
  );
}

/**
 * The owner's press: from now on the chain merges each step as it becomes
 * ready. With `waive` he goes ahead past the reviews as the screen shows them,
 * of a running chain too: the ones that are missing, the ones that ask for a
 * fix and the threads that are open. Every other check holds as ever, and so
 * does what a reviewer found after GitHub was last read, which he has not seen.
 */
export async function startChain(db: Db, rowId: string, by: string, { waive = false } = {}): Promise<void> {
  await db.tx(async (sql) => {
    await lockRow(sql, rowId);
    if ((await stepsOf(sql, rowId)).length === 0) throw new UserError(`The row "${rowId}" has no chain to start.`);
    await sql.query(
      `update rows set chain_started_at = now(), chain_started_by = $2,
         chain_waived_at = case when $3::boolean
           then coalesce((select max(checked_at) from chain_steps where row_id = $1 and state <> 'done'), now())
           else chain_waived_at end
       where id = $1`,
      [rowId, by, waive],
    );
  });
  announce(rowId);
}

/** Stops a started chain. Nothing more is merged until it is started again. What is merged stays merged. */
export async function stopChain(db: Db, rowId: string): Promise<void> {
  await db.tx(async (sql) => {
    const row = await lockRow(sql, rowId);
    const kept = list<string>(row.on_you).filter((line) => !String(line).startsWith(ON_YOU_PREFIX));
    await sql.query(`update rows set chain_started_at = null, chain_started_by = null, chain_waived_at = null, on_you = $2::jsonb where id = $1`, [
      rowId,
      JSON.stringify(kept),
    ]);
  });
  announce(rowId);
}

/* ---- reading GitHub and moving the chain ------------------------------- */

/** `dueAt` comes with the state "merged" and with no other. `unread` is there when this is not all GitHub was asked for. */
type Outcome = Pick<Step, "state" | "note" | "checks" | "headSha" | "mergeSha"> & { dueAt?: string | null; unread?: Unread | null };

/**
 * One read of everything GitHub has on a pull request. A part that could not
 * be read holds the error instead: whether that matters depends on who asks.
 */
type Reading = {
  ci: CiFacts | GitHubError;
  reviews: Review[] | GitHubError;
  commenters: string[] | GitHubError;
  reactions: Reaction[] | GitHubError;
  threads: Thread[] | GitHubError;
  /** Read only for a step that says which reviews it needs. */
  commits: string[] | GitHubError;
  runs: Seen["runs"] | GitHubError;
};

/** A bot with nothing to say can have read an early commit, and say so only on that one. How many commits back is looked. */
const MAX_COMMITS_READ = 30;

async function readAll(gh: GitHub, step: PrName & Pick<Step, "reviews">, { state, about, headSha }: Pull): Promise<Reading> {
  const part = <T>(read: Promise<T>): Promise<T | GitHubError> =>
    read.catch((error: unknown) => {
      if (error instanceof GitHubError) return error;
      throw error;
    });
  const [ci, reviews, commenters, reactions, threads, commits] = await Promise.all([
    part(gh.ci(step.repo, headSha)),
    part(gh.reviews(step.repo, step.pr)),
    part(gh.commenters(step.repo, step.pr)),
    part(gh.reactions(step.repo, step.pr)),
    part(gh.threads(step.repo, step.pr)),
    part(step.reviews ? gh.commits(step.repo, step.pr) : Promise.resolve([])),
  ]);
  const said = { author: about.author, reviews: reviews instanceof GitHubError ? [] : reviews, reactions: reactions instanceof GitHubError ? [] : reactions };
  const asks = commits instanceof GitHubError || !step.reviews ? [] : step.reviews;
  // One request for each commit, so only for a review that nothing else answers.
  const older = commits instanceof GitHubError || !wantsRuns(asks, said) ? [] : commits.slice(-MAX_COMMITS_READ);
  // A commit can have come from another pull request, with what a bot said of that one. GitHub names the open ones, and none once they are closed.
  const isAbout = (run: AppRun) => run.prs.includes(step.pr) || (state === "closed" && run.prs.length === 0);
  const runs = await part(Promise.all(older.map(async (sha): Promise<[string, AppRun[]]> => [sha, (await gh.appRuns(step.repo, sha)).filter(isAbout)])));
  return { ci, reviews, commenters, reactions, threads, commits, runs: runs instanceof GitHubError ? runs : new Map(runs) };
}

/** A part a declared check is answered from. Without it the check has no answer, so the step is left where it stood. */
function needed<T>(part: T | GitHubError): T {
  if (part instanceof GitHubError) throw part;
  return part;
}

/** The review bots still at work on the pull request, or why that cannot be told. Once it is merged or closed, nobody waits for one. */
function reviewingIn(pull: Pull, { ci, reviews, commenters, reactions }: Reading): string[] | GitHubError {
  if (pull.state !== "open") return [];
  if (ci instanceof GitHubError) return ci;
  if (reviews instanceof GitHubError) return reviews;
  if (commenters instanceof GitHubError) return commenters;
  if (reactions instanceof GitHubError) return reactions;
  return reviewingBots({ asked: pull.askedBots, reactions, reviews, commenters, busyApps: ci.busyApps, now: Date.now() });
}

/** The bots that read the pull request and had nothing to say. Which apps review is known only of those a step names, since CI and deploys have checks too. */
function quietIn(asks: ReviewAsk[], reading: Reading): string[] {
  const reactions = reading.reactions instanceof GitHubError ? [] : reading.reactions;
  const { commits, runs } = reading;
  if (commits instanceof GitHubError || runs instanceof GitHubError) return quietBots(reactions);
  const named = asks.flatMap((ask) => ask.anyOf).filter((name) => quietly(name, { reactions, commits, runs }));
  return [...quietBots(reactions), ...named];
}

/**
 * A reading as the screen shows it. A part that could not be read holds
 * nothing up: it stays as it was read before when the pull request is still at
 * the same commit, and is null otherwise.
 */
function factsFrom(step: Pick<Step, "headSha" | "facts" | "reviews"> | null, pull: Pull, reading: Reading, judged: Judged[] = []): PullFacts {
  const { ci, reviews, commenters, threads } = reading;
  const before = step?.headSha === pull.headSha ? step.facts : null;
  const reviewing = reviewingIn(pull, reading);
  const reviewers =
    reviews instanceof GitHubError || threads instanceof GitHubError
      ? null
      : reviewersOf({
          author: pull.about.author,
          asked: pull.asked,
          quiet: quietIn(step?.reviews ?? [], reading),
          reviewing: reviewing instanceof GitHubError ? [] : reviewing,
          reviews,
          threads,
        });
  const commented = commenters instanceof GitHubError || reviewers === null ? null : onlyCommented(pull.about.author, commenters, reviewers);
  return {
    ...pull.about,
    ci: ci instanceof GitHubError ? (before?.ci ?? null) : asJudged(ci.checks, judged),
    reviewers: reviewers ?? before?.reviewers ?? null,
    commented: commented ?? before?.commented ?? null,
  };
}

const notes = (verdicts: Verdict[], state: Verdict["state"]) =>
  verdicts
    .filter((verdict) => verdict.state === state)
    .map((verdict) => `${verdict.label}: ${verdict.note}`)
    .join("; ");

function readyVerdicts(step: Step, pull: Pull, reading: Reading, waitsFor: string[], judged: Judged[], waivedAt: string | null): Verdict[] {
  const verdicts: Verdict[] = [];
  if (waitsFor.length) {
    verdicts.push({ check: CHECK_AFTER, label: "After", state: "waiting", note: `waits for ${waitsFor.join(", ")}` });
  }
  if (pull.draft) {
    verdicts.push({ check: "open", label: "Pull request", state: "failed", note: "still a draft" });
  } else if (pull.mergeable === false) {
    verdicts.push({ check: "open", label: "Pull request", state: "failed", note: "conflicts with its base branch" });
  }
  for (const text of step.ready) {
    const check = parseCheck(text);
    if (check.name === "ci") {
      verdicts.push(ciVerdict(needed(reading.ci), judged));
    } else if (check.name === "threads") {
      const open = needed(reading.threads).filter((thread) => !thread.resolved);
      const held = open.filter((thread) => !wentPast(waivedAt, thread.at)).length;
      if (held > 0) verdicts.push(threadsVerdict(held, []));
      else if (open.length) verdicts.push({ ...threadsVerdict(0, []), note: `you went ahead with ${open.length} open`, waived: true });
      else verdicts.push(threadsVerdict(0, waivedAt === null ? needed(reviewingIn(pull, reading)) : []));
    }
  }
  if (step.reviews) {
    const seen: Seen = {
      author: pull.about.author,
      reviews: needed(reading.reviews),
      reactions: needed(reading.reactions),
      reviewing: needed(reviewingIn(pull, reading)),
      commits: needed(reading.commits),
      runs: needed(reading.runs),
      waivedAt,
    };
    verdicts.push(...step.reviews.map((ask) => reviewVerdict(ask, seen)), ...unaskedVerdict(step.reviews, seen));
  }
  return verdicts;
}

/** True for what a ready check said: it is kept past the merge, so the screen still shows why the step merged. */
const saidBeforeMerge = (verdict: Verdict) =>
  verdict.check !== "merged" && verdict.check !== CHECK_AFTER && parseCheck(verdict.check).name !== "deployed";

/** Where a merged step stands while its deploy is not finished: waiting for it, or stuck once GitHub has had nothing new on it for too long. */
function deploying(waiting: string, since: string): Pick<Outcome, "state" | "note" | "dueAt"> {
  const dueAt = dueFrom(Date.parse(since));
  if (Date.now() < Date.parse(dueAt)) return { state: "merged", note: waiting, dueAt };
  return { state: "stuck", note: `${waiting}, and nothing new has come in for ${count(deployMinutes(), "minute")}` };
}

type Landed = { headSha: string | null; mergeSha: string | null; mergedAt: string };

async function doneOutcome(gh: GitHub, step: Step, { headSha, mergeSha, mergedAt }: Landed, ready: Verdict[]): Promise<Outcome> {
  const verdicts: Verdict[] = [
    ...ready.filter(saidBeforeMerge),
    { check: "merged", label: "Merged", state: "met", note: mergeSha ? mergeSha.slice(0, 7) : "yes" },
  ];
  const silent: string[] = []; // since when each deploy that is not finished has been silent
  for (const text of step.done) {
    const check = parseCheck(text);
    if (check.name === "deployed") {
      const deployments = mergeSha ? await gh.deployments(step.repo, mergeSha) : [];
      const verdict: Verdict = mergeSha
        ? deployedVerdict(text, check.arg, deployments)
        : { check: text, label: "Deploy", state: "waiting", note: "GitHub has not named the merge commit yet" };
      verdicts.push(verdict);
      if (verdict.state === "waiting") silent.push(silentSince(check.arg, deployments, mergedAt));
    }
  }
  const base = { checks: verdicts, headSha, mergeSha };
  // Only what the done checks say moves the step now; what was said before the merge is history.
  const after = verdicts.filter((verdict) => !saidBeforeMerge(verdict));
  const failed = notes(after, "failed");
  if (failed) return { ...base, state: "failed", note: failed };
  const waiting = notes(after, "waiting");
  // With more than one deploy, the one that has been silent longest is the one that is stuck.
  if (waiting) return { ...base, ...deploying(waiting, silent.sort((a, b) => Date.parse(a) - Date.parse(b))[0]) };
  return { ...base, state: "done", note: null };
}

/** A pull request's own words, and the facts beside them, as one read of GitHub gave them. */
type Said = Pick<Step, "title" | "summary" | "facts">;

/**
 * The title and the summary a pull request has right now. Each read writes
 * both over what was kept, so a description that was reworded shows as
 * reworded, and one that lost its opening paragraph shows none.
 */
const saidBy = (pull: Pull, facts: PullFacts): Said => ({
  title: pull.title.replace(/\s+/g, " ").trim() || null,
  summary: summaryOf(pull.body),
  facts,
});

/** A pull request that is a step of no chain, read from GitHub now and kept nowhere. null when there is no such one, or the token cannot see it. */
export async function readPull(gh: GitHub, name: PrName): Promise<(Said & { pull: Pull }) | null> {
  const pull = await gh.pull(name.repo, name.pr);
  return pull && { pull, ...saidBy(pull, factsFrom(null, pull, await readAll(gh, { ...name, reviews: null }, pull))) };
}

/**
 * Writes where a step stands, unless someone else wrote it since `seq` was
 * read. A `seq` is never used twice, so this also holds when the chain was
 * declared again in between: the step that took this one's place has a `seq`
 * of its own, and what was read for the old step is not written to it. A step
 * that is being merged is left to the caller that is merging it, except when
 * the pull request is already merged (`settled`): then there is nothing left
 * to protect.
 *
 * The step that ends a chain ends the waits for that chain in the same write,
 * with the row locked: declared again a moment later, the chain no longer
 * shows that it was done.
 */
async function save(db: Db, step: Step, seq: number, began: string, outcome: Outcome, settled: boolean, said: Said | null): Promise<boolean> {
  const { written, waiting } = await db.tx(async (sql) => {
    if (outcome.state === "done") await sql.query(`select id from rows where id = $1 for update`, [step.rowId]);
    const written = await writeOutcome(sql, step, seq, began, outcome, settled, said);
    return { written, waiting: written && outcome.state === "done" ? await chainMayBeDone(sql, step.rowId) : [] };
  });
  if (!written) return false;
  // Most reports change nothing the screen shows (a check that already passed, reported twice).
  const shown = (one: Outcome, words: Said) => [one.state, one.note, one.checks, owed(one.unread), words.title, words.summary, words.facts];
  if (step.checkedAt === null || !isDeepStrictEqual(shown(step, step), shown(outcome, said ?? step))) announce(step.rowId);
  for (const rowId of waiting) announce(rowId);
  return true;
}

async function writeOutcome(sql: Sql, step: Step, seq: number, began: string, outcome: Outcome, settled: boolean, said: Said | null): Promise<boolean> {
  const written = await sql.query(
    `update chain_steps
        set state = $3, note = $4, checks = $5::jsonb, head_sha = $6, merge_sha = $7, checked_at = now(),
            title = case when $11::boolean then $12 else title end,
            summary = case when $11::boolean then $13 else summary end,
            facts = case when $11::boolean then $14::jsonb else facts end,
            due_at = $15,
            unread = case when $3 = 'done' then null else ${unreadSql("$16::jsonb", "$17")} end,
            seq = nextval('chain_step_seq')
      where row_id = $1 and key = $2 and seq = $8
        and (state <> 'merging' or $9 or checked_at < now() - make_interval(secs => $10))
      returning key`,
    [
      step.rowId,
      step.key,
      outcome.state,
      outcome.note,
      JSON.stringify(outcome.checks),
      outcome.headSha,
      outcome.mergeSha,
      seq,
      settled,
      MERGE_CLAIM_SECONDS,
      said !== null,
      said?.title ?? null,
      said?.summary ?? null,
      said?.facts ? JSON.stringify(said.facts) : null,
      outcome.dueAt ?? null,
      outcome.unread ? JSON.stringify(outcome.unread) : null,
      began,
    ],
  );
  return written.length > 0;
}

/**
 * Writes on a step whether GitHub is asked again after a read that failed, and
 * leaves the rest of it as it stands. `seq` stays, so a read that is still at
 * work can be written.
 */
async function markUnread(db: Db, step: Step, began: string, unread: Unread | null): Promise<void> {
  if (!unread && !step.unread) return;
  const written = await db.query(
    `update chain_steps set unread = ${unreadSql("$3::jsonb", "$6")}
      where row_id = $1 and key = $2 and state <> 'done' and lower(repo) = lower($4) and pr = $5
      returning key`,
    [step.rowId, step.key, unread && JSON.stringify(unread), step.repo, step.pr, began],
  );
  if (written.length && !isDeepStrictEqual(owed(unread), owed(step.unread))) announce(step.rowId);
}

/**
 * Takes the step for merging and returns its new `seq`, or null. Only one
 * caller gets it, only if nobody wrote the step since it was read, and only
 * while the owner's start still stands, and his leave to go past the reviews
 * where it was gone by. So two reports arriving together merge once, and a
 * stop pressed a moment ago holds.
 */
async function claim(sql: Sql, step: Step, began: string, waivedAt: string | null): Promise<number | null> {
  const taken = await sql.query<{ seq: number }>(
    `update chain_steps
        set state = 'merging', checked_at = now(), unread = ${unreadSql("null", "$6")}, seq = nextval('chain_step_seq')
      where row_id = $1 and key = $2 and seq = $3
        and state not in ('merged', 'stuck', 'done')
        and (state <> 'merging' or checked_at < now() - make_interval(secs => $4))
        and exists (select 1 from rows where id = $1 and chain_started_at is not null and ($5::boolean = false or chain_waived_at is not null))
      returning seq`,
    [step.rowId, step.key, step.seq, MERGE_CLAIM_SECONDS, waivedAt !== null, began],
  );
  if (taken.length === 0) return null;
  announce(step.rowId);
  return Number(taken[0].seq);
}

export type Advance = {
  /** The pull requests merged by this call. */
  merged: string[];
  /** Steps whose state changed, as "key: before to after". */
  changed: string[];
  /** Steps GitHub could not be read for. */
  errors: string[];
};

/**
 * Has GitHub run again the checks that are due for it (`ask`). Which ones is
 * written down first, by one caller only and only if nobody wrote the step
 * since it was read, so two reports arriving together ask once. Gives what the
 * checks come to now, and the step's new `seq`, or null when someone else had
 * it.
 */
async function runAgain(db: Db, gh: GitHub, step: Step, sha: string, judged: Judged[]): Promise<{ judged: Judged[]; seq: number } | null> {
  const at = new Date().toISOString();
  const asked = judged.filter((one) => one.ask).map((one): Rerun => ({ check: one.run.name, sha, id: one.run.id!, at }));
  // What was run again on another commit says nothing about this one.
  const reruns = [...step.reruns.filter((rerun) => rerun.sha === sha), ...asked];
  const [taken] = await db.tx(async (sql) => {
    // With the row locked, as declaring a chain has it: declared again in this moment, the chain either keeps this or was there first.
    await sql.query(`select id from rows where id = $1 for update`, [step.rowId]);
    return sql.query<{ seq: number }>(
      `update chain_steps set reruns = $4::jsonb, seq = nextval('chain_step_seq')
        where row_id = $1 and key = $2 and seq = $3 and state not in ('merging', 'merged', 'stuck', 'done')
        returning seq`,
      [step.rowId, step.key, step.seq, JSON.stringify(reruns)],
    );
  });
  if (!taken) return null;
  const seq = Number(taken.seq);
  const after: Judged[] = [];
  let unanswered: GitHubError | null = null;
  for (const one of judged) {
    const answer = !one.ask
      ? { ok: true as const }
      : await gh.runAgain(step.repo, one.run.id!).catch((error: unknown) => {
          if (!(error instanceof GitHubError)) throw error;
          if (error.passes) unanswered = error;
          return { ok: false as const, message: error.message };
        });
    after.push(answer.ok ? one : refused(one, answer.message));
  }
  const no = after.filter((one, index) => judged[index].ask && one.as === "red").map((one) => one.run.id);
  if (no.length) {
    // It was not run again after all, so the next look may ask once more. Another report may have
    // written the step while GitHub answered, so this takes out its own entries, whatever the `seq`.
    await db.query(
      `update chain_steps
          set reruns = (select coalesce(jsonb_agg(one order by nr), '[]'::jsonb)
                          from jsonb_array_elements(reruns) with ordinality as list(one, nr)
                         where not (one->>'at' = $3 and (one->>'id')::bigint = any($4::bigint[])))
        where row_id = $1 and key = $2`,
      [step.rowId, step.key, at, no],
    );
  }
  // GitHub is asked again later, so it has not said no.
  if (unanswered) throw unanswered;
  return { judged: after, seq };
}

/**
 * Reads GitHub for one step, merges it if its turn has come, and writes where
 * it stands. `steps` are the steps that a check of it may need, and `waivedAt`
 * is the chain's.
 */
async function look(db: Db, gh: GitHub, step: Step, waitsFor: string[], steps: Map<string, Standing>, waivedAt: string | null, result: Advance): Promise<{ outcome: Outcome; saved: boolean } | null> {
  const began = new Date().toISOString();
  let outcome: Outcome;
  let seq = step.seq;
  let settled = false;
  let held: Pick<Outcome, "checks" | "headSha"> | null = null; // what this call took the step for merging with, once it did
  let said: Said | null = null; // the pull request's own words, when this call read them
  try {
    const pull = await gh.pull(step.repo, step.pr);
    if (!pull) {
      outcome = { state: "failed", note: "GitHub has no such pull request, or the token cannot see it", checks: [], headSha: step.headSha, mergeSha: step.mergeSha };
    } else if (pull.merged) {
      settled = true;
      said = saidBy(pull, factsFrom(step, pull, await readAll(gh, step, pull)));
      const mergedAt = pull.about.mergedAt ?? new Date().toISOString();
      outcome = await doneOutcome(gh, step, { headSha: pull.headSha, mergeSha: pull.mergeSha, mergedAt }, step.checks);
    } else if (pull.state === "closed") {
      said = saidBy(pull, factsFrom(step, pull, await readAll(gh, step, pull)));
      outcome = { state: "failed", note: "closed without being merged", checks: [], headSha: pull.headSha, mergeSha: null };
    } else {
      const reading = await readAll(gh, step, pull);
      let judged = reading.ci instanceof GitHubError ? [] : judge(step, pull.headSha, reading.ci.failedRuns, steps, Date.now());
      if (judged.some((one) => one.ask)) {
        const ran = await runAgain(db, gh, step, pull.headSha, judged);
        if (ran) ({ judged, seq } = ran);
      }
      const verdicts = readyVerdicts(step, pull, reading, waitsFor, judged, waivedAt);
      said = saidBy(pull, factsFrom(step, pull, reading, judged));
      const base = { checks: verdicts, headSha: pull.headSha, mergeSha: null };
      const failed = notes(verdicts, "failed");
      const waiting = notes(verdicts, "waiting");
      if (waitsFor.length) {
        outcome = { ...base, state: "pending", note: [waiting, failed].filter(Boolean).join("; ") };
      } else if (failed) {
        outcome = { ...base, state: "blocked", note: failed };
      } else if (waiting) {
        outcome = { ...base, state: "waiting", note: waiting };
      } else {
        const claimed = await claim(db, step, began, waivedAt);
        if (claimed === null) {
          // Not started, stopped a moment ago, or another report is merging it right now.
          outcome = { ...base, state: "ready", note: "every check passed" };
        } else {
          seq = claimed;
          held = base;
          settled = true;
          const merge = await gh.merge(step.repo, step.pr, { sha: pull.headSha, method: step.method });
          if (merge.ok) {
            result.merged.push(prName(step));
            // GitHub's own time for the merge comes with the next read. This one is seconds off at most.
            const landed = { headSha: pull.headSha, mergeSha: merge.sha, mergedAt: new Date().toISOString() };
            if (said.facts) said.facts = { ...said.facts, mergedAt: landed.mergedAt };
            outcome = await doneOutcome(gh, step, landed, verdicts).catch((error) => {
              // The merge landed. If the deploy cannot be read just now, say so and let the next report finish it.
              if (!(error instanceof GitHubError)) throw error;
              const merged: Verdict = { check: "merged", label: "Merged", state: "met", note: merge.sha.slice(0, 7) };
              return {
                state: "merged",
                note: error.message,
                checks: [...verdicts, merged],
                headSha: pull.headSha,
                mergeSha: merge.sha,
                dueAt: dueFrom(Date.parse(landed.mergedAt)),
                unread: unreadBy(step, error),
              } satisfies Outcome;
            });
          } else {
            outcome = { ...base, state: "failed", note: `GitHub refused the merge: ${merge.message}` };
          }
        }
      }
    }
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    result.errors.push(`${prName(step)}: ${error.message}`);
    const unread = unreadBy(step, error);
    const kept = { checks: step.checks, headSha: step.headSha, mergeSha: step.mergeSha, unread };
    // GitHub does nothing of what it refuses for its limit, so then the merge is still to come.
    if (held && error instanceof GitHubLimit) outcome = { ...kept, ...held, state: "ready", note: "every check passed" };
    // Otherwise the step is left where it stood, unless this call holds the merge: then say what happened, so
    // the step is not left looking as if it were still being merged. The other exception is a deploy that is
    // due, when GitHub does not say that it can be asked again: the owner has to hear that nobody knows how it went.
    else if (held) outcome = { ...kept, state: "failed", note: error.message };
    else if (deployDue(step) && !(error instanceof GitHubLimit)) {
      outcome = { ...kept, state: "stuck", note: `Nothing new has come in for ${count(deployMinutes(), "minute")}, and GitHub could not be read: ${error.message}` };
    } else {
      await markUnread(db, step, began, unread);
      return null;
    }
  }
  return { outcome, saved: await save(db, step, seq, began, outcome, settled, said) };
}

/**
 * Reads a finished step's pull request once more, for its words and facts
 * only. A done step is never moved again, but its description can still be
 * edited and a review can land after the merge, and a step that finished
 * before Backboard kept these has none. The write
 * holds only if the step is the one that was read: a chain declared again in
 * between has a `seq` of its own.
 */
async function rereadWords(db: Db, gh: GitHub, step: Step, result: Advance): Promise<void> {
  let pull: Pull | null;
  try {
    pull = await gh.pull(step.repo, step.pr);
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    result.errors.push(`${prName(step)}: ${error.message}`);
    return;
  }
  if (!pull) return; // gone from GitHub, or out of the token's sight: what was read while it was there stays
  const said = saidBy(pull, factsFrom(step, pull, await readAll(gh, step, pull)));
  const shown = (words: Said) => [words.title, words.summary, words.facts];
  if (isDeepStrictEqual(shown(said), shown(step))) return;
  const written = await db.query(
    `update chain_steps set title = $4, summary = $5, facts = $6::jsonb, seq = nextval('chain_step_seq')
      where row_id = $1 and key = $2 and seq = $3 and state = 'done' returning key`,
    [step.rowId, step.key, step.seq, said.title, said.summary, JSON.stringify(said.facts)],
  );
  if (written.length) announce(step.rowId);
}

/** What a step that was not looked at says in `errors` when the call's time ran out. */
export const OUT_OF_TIME = "not read: this call ran out of time";

/**
 * Reads GitHub again for the steps named in `refresh` (or all of them), and
 * for any step whose turn comes because a step before it finished in this
 * call. Merges a step when the chain is started and its ready checks pass.
 *
 * A step that is done stays done. Of those named in `refresh` only the pull
 * request's title and summary are read again, after everything else, since
 * where the chain stands matters more than its words.
 *
 * `deadline` (a time in milliseconds, as Date.now gives it) bounds a call
 * whose caller is waiting for an answer: once it has passed, the steps not
 * yet looked at are left as they stand and named in `errors`. A step already
 * being looked at is finished, so a merge is never cut off half way.
 */
export async function advance(
  db: Db,
  gh: GitHub,
  rowId: string,
  refresh: "all" | Set<string> = "all",
  options: { deadline?: number } = {},
): Promise<Advance> {
  const result: Advance = { merged: [], changed: [], errors: [] };
  const chain = await readChain(db, rowId);
  if (!chain) return result;
  const state = new Map(chain.steps.map((step) => [step.key, step.state]));
  const turned = new Set<string>(); // steps that became done in this call

  for (const first of inOrder(chain.steps)) {
    const wanted = refresh === "all" || refresh.has(first.key) || [...first.after, ...first.needs.map((need) => need.step)].some((key) => turned.has(key));
    if (!wanted || first.state === "done") continue;
    if (options.deadline !== undefined && Date.now() >= options.deadline) {
      result.errors.push(`${prName(first)}: ${OUT_OF_TIME}`);
      continue;
    }
    let waitsFor = first.after.filter((key) => state.get(key) !== "done");

    // If another report wrote the step while GitHub was being read, read it again: its facts are newer.
    let step = first;
    let steps = first.needs.length ? standings(await stepsOf(db, rowId)) : NOBODY;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const looked = await look(db, gh, step, waitsFor, steps, chain.waivedAt, result);
      if (!looked) break;
      if (looked.saved) {
        if (looked.outcome.state !== first.state) result.changed.push(`${first.key}: ${first.state} to ${looked.outcome.state}`);
        state.set(first.key, looked.outcome.state);
        if (looked.outcome.state === "done") turned.add(first.key);
        break;
      }
      const now = await stepsOf(db, rowId);
      const fresh = now.find((other) => other.key === step.key);
      if (!fresh || fresh.seq === step.seq || fresh.state === "merging") break; // gone, or being merged by another report
      state.set(fresh.key, fresh.state);
      if (fresh.state === "done") {
        turned.add(fresh.key);
        break;
      }
      // The chain may have been declared again, so the step can name another pull request or wait
      // for other steps. Go by what is declared now, not by what this call read when it began.
      const standing = new Map(now.map((other) => [other.key, other.state]));
      waitsFor = fresh.after.filter((key) => standing.get(key) !== "done");
      steps = standings(now);
      step = fresh;
    }
  }

  for (const step of chain.steps) {
    if (step.state !== "done" || !(refresh === "all" || refresh.has(step.key))) continue;
    if (options.deadline !== undefined && Date.now() >= options.deadline) {
      result.errors.push(`${prName(step)}: ${OUT_OF_TIME}`);
      continue;
    }
    await rereadWords(db, gh, step, result);
  }

  await watchSteps(db, gh, rowId);
  await syncOnYou(db, rowId);
  return result;
}

const NOBODY: Map<string, Standing> = new Map();

/** Each step as a check that needs it goes by it: its name, and since when it is done. */
function standings(steps: Step[]): Map<string, Standing> {
  const name = namer(steps);
  // Where the merge is all there is to a step, GitHub's own time for it is the exact one. Otherwise it was done by the time it was last read.
  const doneAt = (step: Step) => (step.state !== "done" ? null : ((step.done.length === 0 && step.facts?.mergedAt) || step.checkedAt));
  return new Map(steps.map((step) => [step.key, { name: name(step), doneAt: doneAt(step) }]));
}

/** True when a merged step's deploy should have been heard of by now. */
const deployDue = (step: Step) => step.state === "merged" && (step.dueAt === null || Date.parse(step.dueAt) <= Date.now());

/** When GitHub is next asked about a step though it reports nothing, in milliseconds, or null when it is not. */
function nextLook(step: Step): number | null {
  if (step.state === "done") return null;
  if (step.unread) return Date.parse(step.unread.again);
  return step.state === "merged" ? (step.dueAt === null ? 0 : Date.parse(step.dueAt)) : null;
}

/**
 * Sets one timer for each step, in one row or in all of them, that GitHub is
 * to be asked about once at a certain time: a deploy that will have been silent
 * for too long then, or a step that GitHub could not be read for. A report that
 * never arrived is made up for that way, and the chain goes on. If GitHub has
 * nothing new on the deploy either, its step is stuck. The timers live in this
 * process and their times in the table, so a process that starts sets them
 * again (instrumentation.ts).
 */
export async function watchSteps(db: Db, gh: GitHub, rowId: string | null = null): Promise<void> {
  const records = await db.query<StepRecord>(
    `select * from chain_steps where state <> 'done' and (state = 'merged' or unread is not null) and ($1::text is null or row_id = $1)`,
    [rowId],
  );
  // Only a process that starts finds steps that nobody has looked at since their time came.
  for (const step of records.map(toStep)) watch(db, gh, step, rowId === null ? 0 : STILL_DUE_MS);
}

/** `whenPast` is how long to wait where the time has already come. */
function watch(db: Db, gh: GitHub, step: Step, whenPast: number): void {
  const { rowId, key } = step;
  const at = nextLook(step);
  if (at === null) return;
  const look = async () => {
    // It may have been read since, or been given more time.
    const now = (await stepsOf(db, rowId)).find((other) => other.key === key);
    const due = now ? nextLook(now) : null;
    if (due === null) return;
    if (due <= Date.now()) await advance(db, gh, rowId, new Set([key]));
    else watch(db, gh, now!, 0);
  };
  const ms = at - Date.now();
  later(`the step ${key} of ${rowId}`, look, ms > 0 ? ms : whenPast);
}

/**
 * Keeps the row's on_you in step with a started chain: one line for each
 * step that someone has to act on. Only lines that start with ON_YOU_PREFIX
 * are touched, so what a thread wrote stays.
 */
async function syncOnYou(db: Db, rowId: string): Promise<void> {
  const changed = await db.tx(async (sql) => {
    const row = await sql.query<StartRecord & { on_you: unknown }>(
      `select chain_started_at, chain_started_by, on_you from rows where id = $1 for update`,
      [rowId],
    );
    if (row.length === 0) return false;
    const current = list<string>(row[0].on_you).map(String);
    const mine: string[] = [];
    if (row[0].chain_started_at !== null) {
      for (const step of await stepsOf(sql, rowId)) {
        if (step.state === "blocked") mine.push(`${ON_YOU_PREFIX}${prName(step)} is blocked. ${step.note ?? ""}`.trim());
        if (step.state === "failed") mine.push(`${ON_YOU_PREFIX}${prName(step)} failed. ${step.note ?? ""}`.trim());
        if (step.state === "stuck") {
          mine.push(
            `${ON_YOU_PREFIX}${prName(step)} is merged, but its deploy looks stuck. ${step.note ?? ""}. Look at the deploy where it runs. The chain goes on by itself once GitHub hears that it finished.`,
          );
        }
      }
    }
    const next = [...current.filter((line) => !line.startsWith(ON_YOU_PREFIX)), ...mine];
    if (next.length === current.length && next.every((line, index) => line === current[index])) return false;
    await sql.query(`update rows set on_you = $2::jsonb, updated_at = now(), updated_by = 'Backboard' where id = $1`, [
      rowId,
      JSON.stringify(next),
    ]);
    return true;
  });
  if (changed) announce(rowId);
}

/* ---- finding the steps a report from GitHub is about ------------------- */

export type Report =
  | { kind: "pr"; repo: string; pr: number }
  /** `prs`: the pull requests an app's check is about, whichever of their commits it read. */
  | { kind: "head"; repo: string; sha: string; prs?: number[] }
  | { kind: "deploy"; repo: string; sha: string };

/**
 * The steps a report touches, grouped by row. A report about a commit or a
 * deploy is for unfinished steps only. A report about the pull request itself
 * is for its step even when that is done: an edited description changes the
 * summary the screen shows.
 */
export async function stepsFor(db: Sql, report: Report): Promise<Map<string, Set<string>>> {
  const records =
    report.kind === "pr"
      ? await db.query<{ row_id: string; key: string }>(
          `select row_id, key from chain_steps where lower(repo) = lower($1) and pr = $2`,
          [report.repo, report.pr],
        )
      : report.kind === "head"
        ? await db.query<{ row_id: string; key: string }>(
            // A step never read has no head commit on file, so any report from its repo may be about it.
            // A step that asks for reviews takes one of an older commit, so an app's check on one counts.
            `select row_id, key from chain_steps
              where lower(repo) = lower($1) and state not in ('done', 'merged', 'stuck')
                and (head_sha = $2 or head_sha is null or (pr = any($3::int[]) and reviews <> '[]'::jsonb))`,
            [report.repo, report.sha, report.prs ?? []],
          )
        : await db.query<{ row_id: string; key: string }>(
            `select row_id, key from chain_steps
              where lower(repo) = lower($1) and state <> 'done' and (merge_sha = $2 or state = 'merging')`,
            [report.repo, report.sha],
          );
  const out = new Map<string, Set<string>>();
  for (const record of records) {
    const keys = out.get(record.row_id) ?? new Set<string>();
    keys.add(record.key);
    out.set(record.row_id, keys);
  }
  return out;
}
