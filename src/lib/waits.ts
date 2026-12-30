import type { Chain, Step } from "./chain";
import type { Sql } from "./db";
import { UserError } from "./user-error";

/**
 * A wait: a step of a merge chain that merges nothing. It tells the owner to
 * hold off until something is so, and why. He reads it before he presses
 * Merge chain, and the press is his: a wait never holds a merge. That is kept
 * by how a chain is stored: a pull request's `after` names only pull
 * requests, and the waits before it stand apart, in `waits` (see declareChain
 * in chain.ts), so nothing that merges ever looks at one.
 *
 * What a wait is for is up to three conditions, and it is over once each one
 * it has is met:
 *
 *   from    a time has come
 *   chain   another row's merge chain is done
 *   event   something in words has happened, which only a thread can say
 */
export type Wait = {
  rowId: string;
  key: string;
  /** Its place among all steps of the chain, the pull requests too. */
  position: number;
  /** The steps before it, pull requests and waits. */
  after: string[];
  why: string;
  from: string | null;
  /** The row whose chain it waits for, as that chain stands now. */
  chain: { rowId: string; title: string; done: number; total: number } | null;
  /** When that chain was done. It is kept, because the row may be given another chain after it. */
  chainDoneAt: string | null;
  /** In words that read on from "Wait until". */
  event: string | null;
  /** When a thread said that it had happened. */
  eventAt: string | null;
};

export type WaitInput = {
  why?: string;
  /** A time with its zone, as in 2026-12-26T09:00:00-06:00. */
  from?: string;
  /** The id of another row. */
  chain?: string;
  event?: string;
  happened?: boolean;
};

export type DeclaredWait = { why: string; from: string | null; chain: string | null; event: string | null; happened: boolean | null };

export const MAX_WHY = 300;
export const MAX_EVENT = 120;
const TIME_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Whether the calendar has this day. Date.parse takes February 30 for March 2. */
const isDay = (day: string) => {
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
};

/** Checks a declared wait and settles its spelling. Throws UserError with what to fix. */
export function checkWait(key: string, input: WaitInput): DeclaredWait {
  const line = (name: "why" | "event", max: number): string | null => {
    const text = (input[name] ?? "").replace(/\s+/g, " ").trim();
    if (text.length > max) throw new UserError(`Wait "${key}": ${name} is ${text.length} characters, and it holds at most ${max}. The rest belongs in the row's doc.`);
    return text || null;
  };
  const why = line("why", MAX_WHY);
  if (!why) throw new UserError(`Wait "${key}" has no why. Say in a sentence or two why the owner should hold off until then.`);
  const event = line("event", MAX_EVENT);
  const chain = input.chain?.trim() || null;
  const from = input.from?.trim() || null;
  if (from && (!TIME_SHAPE.test(from) || Number.isNaN(Date.parse(from)) || !isDay(from.slice(0, 10)))) {
    throw new UserError(`Wait "${key}": "${from}" is not a time with its zone. Write it as 2026-12-26T09:00:00-06:00, or in UTC as 2026-12-26T15:00:00Z.`);
  }
  if (!from && !chain && !event) {
    throw new UserError(`Wait "${key}" does not say until when. Give from (a time), chain (the row whose merge chain comes first), event (what has to happen, in words), or more than one of them.`);
  }
  if (!event && input.happened !== undefined) {
    throw new UserError(`Wait "${key}" has happened and no event. Backboard sees by itself when a time has come and when a chain is done.`);
  }
  return { why, from: from && new Date(from).toISOString(), chain, event, happened: input.happened ?? null };
}

/* ---- where a wait stands ---------------------------------------------- */

export type Condition = { kind: "from" | "chain" | "event"; met: boolean };

/** What a wait is for, in the order it is said. */
export function conditions(wait: Wait, now: number): Condition[] {
  const out: Condition[] = [];
  if (wait.from) out.push({ kind: "from", met: Date.parse(wait.from) <= now });
  if (wait.chain) out.push({ kind: "chain", met: wait.chainDoneAt !== null });
  if (wait.event) out.push({ kind: "event", met: wait.eventAt !== null });
  return out;
}

export const isOver = (wait: Wait, now: number) => conditions(wait, now).every((condition) => condition.met);

/**
 * How a wait stands: `standing` tells the owner to hold off, `over` that he
 * no longer has to, and `skipped` that he went ahead without it: he started
 * the chain, or everything the wait was before is merged.
 */
export type WaitState = "standing" | "over" | "skipped";

export function waitState(wait: Wait, chain: Chain, now: number): WaitState {
  if (isOver(wait, now)) return "over";
  if (chain.startedAt !== null) return "skipped";
  return rightAfter(wait.key, chain).some((step) => !isMerged(step)) ? "standing" : "skipped";
}

/** The waits the owner should heed before he presses Merge chain, in the order of the chain. */
export const standingWaits = (chain: Chain, now: number) => chain.waits.filter((wait) => waitState(wait, chain, now) === "standing");

const isMerged = (step: Step) => step.mergeSha !== null || ["merged", "stuck", "done"].includes(step.state);

/**
 * Every key that can be reached from `start` through `next`, `start` too. Each
 * is gone to once: thirty steps that all wait for each other have hundreds of
 * millions of ways through them.
 */
export function reach(start: string[], next: (key: string) => string[]): Set<string> {
  const found = new Set(start);
  for (const key of found) for (const other of next(key)) found.add(other); // a Set also goes over what is added on the way
  return found;
}

/** The pull requests that come next after a wait. There may be other waits in between. */
function rightAfter(key: string, chain: Chain): Step[] {
  const waits = reach([key], (one) => chain.waits.filter((wait) => wait.after.includes(one)).map((wait) => wait.key));
  return chain.steps.filter((step) => step.waits.some((one) => waits.has(one)));
}

/**
 * The steps from which the way on is open: a pull request once it is done, and
 * a wait once the way to it is open and it no longer stands.
 */
export function openWays(chain: Chain, now: number): Set<string> {
  const waits = new Map(chain.waits.map((wait) => [wait.key, wait]));
  const passed = new Set([
    ...chain.steps.filter((step) => step.state === "done").map((step) => step.key),
    ...chain.waits.filter((wait) => waitState(wait, chain, now) !== "standing").map((wait) => wait.key),
  ]);
  const isOpen = (key: string) => [...reach([key], (one) => waits.get(one)?.after ?? [])].every((one) => passed.has(one));
  return new Set([...passed].filter(isOpen));
}

/** Whether a wait right before this step tells the owner to hold off. */
export const isWaitedFor = (step: Step, chain: Chain, now: number) => standingWaits(chain, now).some((wait) => rightAfter(wait.key, chain).includes(step));

/** The next time at which a wait of these chains may be over by itself, or null. */
export function nextTime(chains: Iterable<Chain>, now: number): number | null {
  const times = [...chains].flatMap((chain) => standingWaits(chain, now)).flatMap((wait) => (wait.from ? [Date.parse(wait.from)] : []));
  const coming = times.filter((time) => time > now);
  return coming.length ? Math.min(...coming) : null;
}

/** What a wait is still for, or all it was for once it is over: what stands after "Wait until", put together with "and". */
export function stillFor(wait: Wait, now: number): Condition[] {
  const all = conditions(wait, now);
  const left = all.filter((condition) => !condition.met);
  return left.length ? left : all;
}

/** A condition in words that read on from "Wait until". Its time is as `time` writes it. */
export function conditionWords(wait: Wait, kind: Condition["kind"], time: (iso: string) => string = (iso) => iso): string {
  if (kind === "from") return time(wait.from!);
  return kind === "chain" ? `“${wait.chain!.title}” has merged` : wait.event!;
}

export const untilWords = (wait: Wait, now: number) =>
  stillFor(wait, now)
    .map(({ kind }) => conditionWords(wait, kind))
    .join(", and ");

/** Every step of a chain in the order it was declared in, the waits too. */
export const everyStep = (chain: Chain): (Step | Wait)[] => [...chain.steps, ...chain.waits].sort((a, b) => a.position - b.position);

export const isWait = (step: Step | Wait): step is Wait => "why" in step;

/* ---- the table --------------------------------------------------------- */

export type WaitRecord = {
  row_id: string;
  key: string;
  position: number;
  after: unknown;
  why: string;
  from_at: Date | string | null;
  on_row: string | null;
  on_row_title: string | null;
  on_row_done: number | string;
  on_row_total: number | string;
  on_row_done_at: Date | string | null;
  event: string | null;
  event_at: Date | string | null;
};

const iso = (value: Date | string | null) => (value === null ? null : new Date(value).toISOString());

export const toWait = (r: WaitRecord): Wait => ({
  rowId: r.row_id,
  key: r.key,
  position: Number(r.position),
  after: (typeof r.after === "string" ? JSON.parse(r.after) : r.after) as string[],
  why: r.why,
  from: iso(r.from_at),
  chain: r.on_row === null ? null : { rowId: r.on_row, title: r.on_row_title ?? r.on_row, done: Number(r.on_row_done), total: Number(r.on_row_total) },
  chainDoneAt: iso(r.on_row_done_at),
  event: r.event,
  eventAt: iso(r.event_at),
});

/** The waits of every chain, each a WaitRecord. */
export const WAITS_SQL = `
  select w.*, r.title as on_row_title,
         (select count(*) from chain_steps s where s.row_id = w.on_row and s.state = 'done') as on_row_done,
         (select count(*) from chain_steps s where s.row_id = w.on_row) as on_row_total
    from chain_waits w left join rows r on r.id = w.on_row`;

/** The waits of one row's chain, or of every row's, each chain's in its own order. */
export async function readWaits(sql: Sql, rowId: string | null = null): Promise<Wait[]> {
  const records = await sql.query<WaitRecord>(`${WAITS_SQL} where $1::text is null or w.row_id = $1 order by w.row_id, w.position, w.key`, [rowId]);
  return records.map(toWait);
}

/**
 * Marks the waits on this row's chain as met when every step of it is done,
 * and gives the rows they are on. Called by whatever may make that so, in the
 * same transaction and with this row locked: when its last step is done, when
 * its chain is declared, and when a wait on it is.
 */
export async function chainMayBeDone(sql: Sql, rowId: string): Promise<string[]> {
  const met = await sql.query<{ row_id: string }>(
    `update chain_waits set on_row_done_at = now()
      where on_row = $1 and on_row_done_at is null
        and exists (select 1 from chain_steps where row_id = $1)
        and not exists (select 1 from chain_steps where row_id = $1 and state <> 'done')
      returning row_id`,
    [rowId],
  );
  return [...new Set(met.map((wait) => wait.row_id))];
}
