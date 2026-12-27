import { CHAIN_ON_YOU_PREFIX, readAsk } from "./asks";
import type { Db, Sql } from "./db";
import { splitDoc } from "./doc";
import { announceText } from "./live";

/**
 * Reading and writing rows and docs. The connector's row and doc calls and the screen
 * both go through here, so there is one place that touches the tables.
 */

/** A mistake by the caller, worth telling them about in plain words. */
export class UserError extends Error {}

export type Row = {
  id: string;
  parentId: string | null;
  title: string;
  /** A word or two the thread sets. The tool never works it out. */
  status: string;
  /** While waiting: what for, and until when. */
  waitingOn: string | null;
  /** What the owner has to decide or do, one line each. */
  onYou: string[];
  threadUrl: string | null;
  position: number;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  /** The owner's mark on the row's status, made from the screen. null when he made none, or undid it. */
  ownerMark: OwnerMark | null;
  /** The on_you lines the owner ticked off from the screen, oldest first. */
  ticked: Ticked[];
};

/**
 * The owner marked a row from the screen. It is his word about his side of the row, so it is kept
 * as his: who, when, and what the row said before, which is what an undo puts back.
 */
export type OwnerMark = {
  /** The status his mark set. Today that is always Done. */
  status: string;
  at: string;
  by: string;
  was: { status: string; waitingOn: string | null; onYou: string[] };
  /**
   * Set once a thread has written another status since. The mark is then history the screen and
   * the connector still show, and no longer what the row says.
   */
  overridden?: { status: string; at: string; by: string | null };
};

/** One on_you line the owner ticked off from the screen. */
export type Ticked = { line: string; at: string; by: string };

/** A row as the list shows it: where it sits, and its doc's plan counts. */
export type TreeRow = Row & {
  depth: number;
  childCount: number;
  docVersion: number | null;
  planDone: number;
  planTotal: number;
};

export type Doc = {
  rowId: string;
  version: number;
  body: string;
  planDone: number;
  planTotal: number;
  writtenAt: string;
  writtenBy: string | null;
};

export type RowWithDoc = { row: Row; doc: Doc | null };

export type RowRead = RowWithDoc & {
  /** The rows above this one, top first, each with its doc. */
  above: RowWithDoc[];
  children: TreeRow[];
};

export const MAX_DOC_BYTES = 400_000;
/** The status the owner's mark sets. */
export const OWNER_DONE = "Done";
// How many ticked lines a row remembers. Past this the oldest are forgotten, and a thread could write one of those again.
const MAX_TICKED = 200;
const MAX_LINE = 2_000;
const ID_SHAPE = /^[a-z0-9][a-z0-9-]{0,62}$/;
// How far up a read walks. No real tree is this deep; it only stops a walk through damaged data.
const MAX_DEPTH = 200;
// Any constant works; it only has to differ from the migration lock in db.ts.
const TREE_LOCK = 727274002;

/**
 * One writer at a time changes the shape of the tree: which row sits under
 * which, in what order, and under what id. Without it, two moves made at the
 * same moment can each look fine against the tree as it was and together tie
 * rows into a loop. The lock lasts until the transaction ends.
 */
async function lockTree(sql: Sql): Promise<void> {
  await sql.query("select pg_advisory_xact_lock($1)", [TREE_LOCK]);
}

type RowRecord = {
  id: string;
  parent_id: string | null;
  title: string;
  status: string;
  waiting_on: string | null;
  on_you: unknown;
  thread_url: string | null;
  position: number;
  archived: boolean;
  created_at: Date | string;
  updated_at: Date | string;
  updated_by: string | null;
  owner_mark: unknown;
  owner_ticked: unknown;
};

type DocRecord = {
  row_id: string;
  version: number;
  body: string;
  plan_done: number;
  plan_total: number;
  written_at: Date | string;
  written_by: string | null;
};

const iso = (value: Date | string) => new Date(value).toISOString();

/** A jsonb value as the driver gave it: already parsed, or still text. */
const parsed = (value: unknown): unknown => (typeof value === "string" ? JSON.parse(value) : value);

const sameWord = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function toRow(r: RowRecord): Row {
  const onYou = parsed(r.on_you);
  const mark = parsed(r.owner_mark);
  const ticked = parsed(r.owner_ticked);
  return {
    id: r.id,
    parentId: r.parent_id,
    title: r.title,
    status: r.status,
    waitingOn: r.waiting_on,
    onYou: Array.isArray(onYou) ? onYou.map(String) : [],
    threadUrl: r.thread_url,
    position: Number(r.position),
    archived: r.archived,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    updatedBy: r.updated_by,
    ownerMark: mark && typeof mark === "object" ? (mark as OwnerMark) : null,
    ticked: Array.isArray(ticked) ? (ticked as Ticked[]) : [],
  };
}

/**
 * Whether a thread wrote another status over the owner's mark and the row still says something
 * else than he marked. That is the state worth showing: once the row says his word again, whoever
 * wrote it, there is nothing left to flag.
 */
export function markWrittenOver(row: Pick<Row, "status" | "ownerMark">): boolean {
  return row.ownerMark?.overridden !== undefined && !sameWord(row.status, row.ownerMark.status);
}

/** Whether the owner's mark is what the row says now: he made one, and no thread has written another status since. */
export function markStands(row: Pick<Row, "status" | "ownerMark">): boolean {
  return row.ownerMark !== null && !row.ownerMark.overridden && sameWord(row.status, row.ownerMark.status);
}

function toDoc(d: DocRecord): Doc {
  return {
    rowId: d.row_id,
    version: d.version,
    body: d.body,
    planDone: d.plan_done,
    planTotal: d.plan_total,
    writtenAt: iso(d.written_at),
    writtenBy: d.written_by,
  };
}

const LATEST_DOCS = `select distinct on (row_id) * from docs order by row_id, version desc`;

/**
 * Every row in the order the list shows them: each parent followed by its
 * children. An archived row is left out along with everything under it.
 */
export async function listRows(db: Sql, options: { includeArchived?: boolean } = {}): Promise<TreeRow[]> {
  const records = await db.query<RowRecord & { doc_version: number | null; plan_done: number | null; plan_total: number | null }>(
    `select r.*, d.version as doc_version, d.plan_done, d.plan_total
       from rows r
       left join (${LATEST_DOCS}) d on d.row_id = r.id
      order by r.position, r.created_at, r.id`,
  );
  const byParent = new Map<string | null, typeof records>();
  for (const record of records) {
    if (record.archived && !options.includeArchived) continue;
    const list = byParent.get(record.parent_id) ?? [];
    list.push(record);
    byParent.set(record.parent_id, list);
  }
  const out: TreeRow[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const record of byParent.get(parent) ?? []) {
      out.push({
        ...toRow(record),
        depth,
        childCount: (byParent.get(record.id) ?? []).length,
        docVersion: record.doc_version,
        planDone: record.plan_done ?? 0,
        planTotal: record.plan_total ?? 0,
      });
      walk(record.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

async function latestDoc(db: Sql, rowId: string): Promise<Doc | null> {
  const [record] = await db.query<DocRecord>(
    `select * from docs where row_id = $1 order by version desc limit 1`,
    [rowId],
  );
  return record ? toDoc(record) : null;
}

/** The text of the given versions of docs. */
export async function docBodies(db: Sql, wanted: { rowId: string; version: number }[]): Promise<{ rowId: string; version: number; body: string }[]> {
  if (wanted.length === 0) return [];
  const records = await db.query<Pick<DocRecord, "row_id" | "version" | "body">>(
    `select d.row_id, d.version, d.body
       from docs d
       join jsonb_to_recordset($1::jsonb) as want("rowId" text, version integer) on want."rowId" = d.row_id and want.version = d.version`,
    [JSON.stringify(wanted)],
  );
  return records.map((record) => ({ rowId: record.row_id, version: record.version, body: record.body }));
}

/** One stored version of a row's doc, or null when there is no such version. */
export async function docAt(db: Sql, rowId: string, version: number): Promise<Doc | null> {
  const [record] = await db.query<DocRecord>(`select * from docs where row_id = $1 and version = $2`, [
    rowId,
    version,
  ]);
  return record ? toDoc(record) : null;
}

/** Every stored version of a row's doc, newest first, without the text. */
export async function docVersions(
  db: Sql,
  rowId: string,
): Promise<{ version: number; writtenAt: string; writtenBy: string | null }[]> {
  const records = await db.query<Pick<DocRecord, "version" | "written_at" | "written_by">>(
    `select version, written_at, written_by from docs where row_id = $1 order by version desc`,
    [rowId],
  );
  return records.map((r) => ({ version: r.version, writtenAt: iso(r.written_at), writtenBy: r.written_by }));
}

/** One row with its doc, the docs of the rows above it, and the rows right under it. */
export async function readRow(db: Sql, id: string): Promise<RowRead> {
  const chain = await db.query<RowRecord & { hops: number }>(
    `with recursive up as (
       select r.*, 0 as hops from rows r where r.id = $1
       union all
       select p.*, up.hops + 1 from rows p join up on p.id = up.parent_id where up.hops < $2
     )
     select * from up order by hops desc`,
    [id, MAX_DEPTH],
  );
  if (chain.length === 0) throw new UserError(`There is no row "${id}". Call tree to see the rows.`);
  // setRow never stores a loop. If the data holds one anyway, say so instead of reading it round and round.
  if (new Set(chain.map((record) => record.id)).size !== chain.length) {
    throw new Error(`The rows above "${id}" form a loop.`);
  }
  const withDocs: RowWithDoc[] = [];
  for (const record of chain) {
    withDocs.push({ row: toRow(record), doc: await latestDoc(db, record.id) });
  }
  const self = withDocs.pop()!;
  const all = await listRows(db, { includeArchived: true });
  const children = all.filter((r) => r.parentId === id && !r.archived);
  return { ...self, above: withDocs, children };
}

export type SetRowInput = {
  /** The row to change. Leave out to create a row. */
  row?: string;
  /** For a new row only: the id to give it. Left out, one is made from the title. */
  id?: string;
  title?: string;
  /** The row this one sits under. null moves it to the top level. */
  parent?: string | null;
  status?: string;
  waitingOn?: string | null;
  onYou?: string[];
  threadUrl?: string | null;
  /** Put the row right after this sibling. */
  after?: string;
  /** Put the row first among its siblings. */
  first?: boolean;
  archived?: boolean;
  by?: string | null;
};

function slug(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return base || "row";
}

function oneLine(name: string, value: string): string {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length > MAX_LINE) throw new UserError(`${name} is too long. Keep it to a line and put detail in the doc.`);
  return text;
}

const emptyToNull = (value: string | null | undefined) => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const text = value.trim();
  return text === "" ? null : text;
};

async function mustExist(sql: Sql, id: string, what: string): Promise<RowRecord> {
  const [record] = await sql.query<RowRecord>(`select * from rows where id = $1`, [id]);
  if (!record) throw new UserError(`${what} "${id}" does not exist. Call tree to see the rows.`);
  return record;
}

/** Reads a row and holds it until the transaction ends, so two writers land one after the other. */
async function lockRow(sql: Sql, id: string): Promise<RowRecord> {
  const [record] = await sql.query<RowRecord>(`select * from rows where id = $1 for update`, [id]);
  if (!record) throw new UserError(`The row "${id}" does not exist. Call tree to see the rows.`);
  return record;
}

async function isUnder(sql: Sql, id: string, ancestor: string): Promise<boolean> {
  const found = await sql.query(
    // "union", not "union all": a row met twice is dropped, so the walk ends even through damaged data.
    `with recursive up as (
       select r.id, r.parent_id from rows r where r.id = $1
       union
       select p.id, p.parent_id from rows p join up on p.id = up.parent_id
     )
     select 1 from up where id = $2`,
    [id, ancestor],
  );
  return found.length > 0;
}

/** Where a row lands among its siblings: after one of them, first, or last. The caller holds the tree lock. */
async function place(
  sql: Sql,
  parent: string | null,
  self: string | null,
  where: { after?: string; first?: boolean },
): Promise<number> {
  const siblings = await sql.query<{ id: string; position: number }>(
    `select id, position from rows
      where parent_id is not distinct from $1 and id is distinct from $2
      order by position, created_at, id`,
    [parent, self],
  );
  const positions = siblings.map((s) => Number(s.position));
  if (where.after !== undefined) {
    const index = siblings.findIndex((s) => s.id === where.after);
    if (index === -1) {
      throw new UserError(`"${where.after}" is not a row beside this one, so it cannot be placed after it.`);
    }
    const next = positions[index + 1];
    if (next === undefined) return positions[index] + 1;
    const middle = (positions[index] + next) / 2;
    if (middle > positions[index] && middle < next) return middle;
    // The gap between the two has been halved until no number fits in it (about fifty placements at
    // one spot). Space the siblings out again, in the order they are in, and take the freed slot.
    for (let i = 0; i < siblings.length; i += 1) {
      await sql.query(`update rows set position = $2 where id = $1`, [siblings[i].id, i + 1]);
    }
    return index + 1.5;
  }
  if (where.first) return positions.length ? positions[0] - 1 : 1;
  return positions.length ? positions[positions.length - 1] + 1 : 1;
}

export type SetRowResult = {
  row: Row;
  created: boolean;
  /** Lines the call sent for on_you that were left out, because the owner ticked them off from the screen. */
  leftOut: Ticked[];
  /** The owner's mark, when this call wrote another status over it. */
  overrode: OwnerMark | null;
};

/**
 * Creates a row, or changes the fields given on an existing one. This is a thread's write. Two
 * things the owner did from the screen outlast it: a line he ticked off stays off on_you, and a
 * status written over his mark is recorded on the mark. The caller is told of both.
 */
export async function setRow(db: Db, input: SetRowInput): Promise<SetRowResult> {
  if (input.after !== undefined && input.first) {
    throw new UserError("Give after or first, not both.");
  }
  const title = input.title === undefined ? undefined : oneLine("The title", input.title);
  if (title === "") throw new UserError("A row needs a title.");
  const status = input.status === undefined ? undefined : oneLine("The status", input.status);
  if (status === "") throw new UserError("A row needs a status. Use Not started when nothing has begun.");
  const waitingOn = emptyToNull(
    typeof input.waitingOn === "string" ? oneLine("waiting_on", input.waitingOn) : input.waitingOn,
  );
  const threadUrl = emptyToNull(input.threadUrl);
  if (threadUrl && !/^https?:\/\//i.test(threadUrl)) {
    throw new UserError("The thread link has to be an http or https URL.");
  }
  const onYou = input.onYou
    ?.map((line) => oneLine("An on_you line", line))
    .filter((line) => line !== "" && !line.startsWith(CHAIN_ON_YOU_PREFIX));
  const by = emptyToNull(input.by) ?? null;

  const written = await db.tx(async (sql): Promise<SetRowResult> => {
    await lockTree(sql);
    if (input.row === undefined) {
      if (title === undefined) throw new UserError("A new row needs a title.");
      const parent = input.parent ?? null;
      if (parent !== null) await mustExist(sql, parent, "The parent row");
      let id = input.id?.trim();
      if (id !== undefined) {
        if (!ID_SHAPE.test(id)) {
          throw new UserError("A row id is lowercase letters, digits and hyphens, at most 63 characters.");
        }
        const taken = await sql.query(`select 1 from rows where id = $1`, [id]);
        if (taken.length) throw new UserError(`A row "${id}" already exists.`);
      } else {
        const base = slug(title);
        id = base;
        for (let n = 2; (await sql.query(`select 1 from rows where id = $1`, [id])).length; n += 1) {
          id = `${base}-${n}`;
        }
      }
      const position = await place(sql, parent, null, { after: input.after, first: input.first });
      const [record] = await sql.query<RowRecord>(
        `insert into rows (id, parent_id, title, status, waiting_on, on_you, thread_url, position, archived, updated_by)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
         returning *`,
        [
          id,
          parent,
          title,
          status ?? "Not started",
          waitingOn ?? null,
          JSON.stringify(onYou ?? []),
          threadUrl ?? null,
          position,
          input.archived ?? false,
          by,
        ],
      );
      return { row: toRow(record), created: true, leftOut: [], overrode: null };
    }

    if (input.id !== undefined) throw new UserError("A row's id cannot be changed once it exists.");
    const current = await lockRow(sql, input.row);

    let parent = current.parent_id;
    if (input.parent !== undefined && input.parent !== current.parent_id) {
      if (input.parent !== null) {
        await mustExist(sql, input.parent, "The parent row");
        if (await isUnder(sql, input.parent, input.row)) {
          throw new UserError("A row cannot be moved under itself or under a row beneath it.");
        }
      }
      parent = input.parent;
    }
    const moved = parent !== current.parent_id;
    const position =
      moved || input.after !== undefined || input.first
        ? await place(sql, parent, input.row, { after: input.after, first: input.first })
        : Number(current.position);

    const before = toRow(current);
    // A line the owner ticked off stays off, whatever list a thread sends: a thread that still
    // holds the row as it was would otherwise put it back without knowing he had answered it. The
    // word for its kind does not count: the same line in another part of his list is the same ask.
    // A line that is on the row now is not off, whatever he ticked: he left it there or put it back.
    const ticks = new Map(before.ticked.map((entry) => [readAsk(entry.line).words, entry]));
    const off = (line: string) => (before.onYou.includes(line) ? undefined : ticks.get(readAsk(line).words));
    const leftOut = (onYou ?? []).flatMap((line) => off(line) ?? []);
    const kept = onYou?.filter((line) => !off(line));
    // Another status over the owner's mark is written, since work can start again on his word in a
    // thread. The mark keeps a note of it, so the screen and the next read still show what he did.
    let mark = before.ownerMark;
    let overrode: OwnerMark | null = null;
    if (mark && markStands(before) && status !== undefined && !sameWord(status, mark.status)) {
      mark = { ...mark, overridden: { status, at: new Date().toISOString(), by } };
      overrode = mark;
    }

    const [record] = await sql.query<RowRecord>(
      `update rows set
         parent_id  = $2,
         title      = $3,
         status     = $4,
         waiting_on = $5,
         on_you     = $6::jsonb,
         thread_url = $7,
         position   = $8,
         archived   = $9,
         updated_at = now(),
         updated_by = $10,
         owner_mark = $11::jsonb
       where id = $1
       returning *`,
      [
        input.row,
        parent,
        title ?? current.title,
        status ?? current.status,
        waitingOn === undefined ? current.waiting_on : waitingOn,
        JSON.stringify(
          kept === undefined ? before.onYou : [...kept, ...before.onYou.filter((line) => line.startsWith(CHAIN_ON_YOU_PREFIX))],
        ),
        threadUrl === undefined ? current.thread_url : threadUrl,
        position,
        input.archived ?? current.archived,
        by ?? current.updated_by,
        mark === null ? null : JSON.stringify(mark),
      ],
    );
    return { row: toRow(record), created: false, leftOut, overrode };
  });
  announceText(written.row.id);
  return written;
}

export type OwnerMove =
  /**
   * Mark the row Done: the status says Done and every line on the owner is ticked off. `seen` is
   * when the row was last changed, as the page he pressed on showed it: the mark closes whatever
   * is on the row, so it is only made on the row he was looking at.
   */
  | { move: "done"; seen?: string }
  /** Undo that mark: the row says again what it said before it. */
  | { move: "not-done" }
  /** Tick off one line that is on the owner. */
  | { move: "tick"; line: string }
  /** Put a ticked line back on the owner. */
  | { move: "untick"; line: string };

/**
 * What the owner can change from the screen. Each move is about his side of a row: whether he is
 * satisfied with it, and the lines that are on him. None of them needs a thread to do anything
 * next, which matters because nothing tells a thread that he made one. The plan, the doc, the
 * merge chain's steps and where the row sits stay a thread's to write.
 *
 * Every move can be undone from the screen, and a move that no longer fits the row (it was changed
 * since the page was drawn) changes nothing. `stale` says that this is why a mark was not made, so
 * the screen can tell him to look again.
 */
export async function ownerMove(
  db: Db,
  input: OwnerMove & { row: string; by: string },
): Promise<{ row: Row; changed: boolean; stale: boolean }> {
  const made = await db.tx(async (sql) => {
    const current = toRow(await lockRow(sql, input.row));
    const at = new Date().toISOString();
    const by = input.by;
    const chainLines = current.onYou.filter((line) => line.startsWith(CHAIN_ON_YOU_PREFIX));
    const lines = current.onYou.filter((line) => !line.startsWith(CHAIN_ON_YOU_PREFIX));
    // One entry per line: ticking a line again replaces its older entry.
    const tick = (ticked: Ticked[], more: string[]): Ticked[] =>
      [...ticked.filter((entry) => !more.includes(entry.line)), ...more.map((line) => ({ line, at, by }))].slice(-MAX_TICKED);

    let next: Pick<Row, "status" | "waitingOn" | "onYou" | "ownerMark" | "ticked"> | null = null;
    if (input.move === "done") {
      // A thread may have put a new line on him, or changed what the row waits on, after his page
      // was drawn. Marking that row Done would tick off an ask he never saw.
      if (input.seen !== undefined && input.seen !== current.updatedAt) return { row: current, changed: false, stale: true };
      if (!sameWord(current.status, OWNER_DONE)) {
        next = {
          status: OWNER_DONE,
          waitingOn: null,
          // The merge chain's own lines are not his to tick: they follow the chain.
          onYou: chainLines,
          ownerMark: { status: OWNER_DONE, at, by, was: { status: current.status, waitingOn: current.waitingOn, onYou: lines } },
          ticked: tick(current.ticked, lines),
        };
      }
    } else if (input.move === "not-done") {
      const mark = current.ownerMark;
      if (mark && markStands(current)) {
        // Only what the mark itself ticked comes back: the lines whose tick is still the mark's.
        // A line he put back since is on the row already, and one he then ticked again on its own
        // stays ticked.
        const byMark = new Set(current.ticked.filter((entry) => entry.at === mark.at).map((entry) => entry.line));
        const back = mark.was.onYou.filter((line) => byMark.has(line));
        next = {
          status: mark.was.status,
          // What a thread wrote here since the mark is newer than what the mark cleared.
          waitingOn: current.waitingOn ?? mark.was.waitingOn,
          onYou: [...back, ...current.onYou.filter((line) => !back.includes(line))],
          ownerMark: null,
          ticked: current.ticked.filter((entry) => !(entry.at === mark.at && byMark.has(entry.line))),
        };
      }
    } else if (input.move === "tick") {
      if (lines.includes(input.line)) {
        next = {
          status: current.status,
          waitingOn: current.waitingOn,
          onYou: current.onYou.filter((line) => line !== input.line),
          ownerMark: current.ownerMark,
          ticked: tick(current.ticked, [input.line]),
        };
      }
    } else if (current.ticked.some((entry) => entry.line === input.line)) {
      next = {
        status: current.status,
        waitingOn: current.waitingOn,
        onYou: lines.includes(input.line) ? current.onYou : [...lines, input.line, ...chainLines],
        ownerMark: current.ownerMark,
        ticked: current.ticked.filter((entry) => entry.line !== input.line),
      };
    }
    if (!next) return { row: current, changed: false, stale: false };

    const [record] = await sql.query<RowRecord>(
      `update rows set
         status       = $2,
         waiting_on   = $3,
         on_you       = $4::jsonb,
         owner_mark   = $5::jsonb,
         owner_ticked = $6::jsonb,
         updated_at   = now(),
         updated_by   = $7
       where id = $1
       returning *`,
      [
        input.row,
        next.status,
        next.waitingOn,
        JSON.stringify(next.onYou),
        next.ownerMark === null ? null : JSON.stringify(next.ownerMark),
        JSON.stringify(next.ticked),
        `${by} (on the screen)`,
      ],
    );
    return { row: toRow(record), changed: true, stale: false };
  });
  if (made.changed) announceText(input.row);
  return made;
}

async function saveDoc(sql: Sql, rowId: string, version: number, body: string, by: string | null): Promise<Doc> {
  if (Buffer.byteLength(body, "utf8") > MAX_DOC_BYTES) {
    throw new UserError(
      `The doc would be over ${MAX_DOC_BYTES / 1000} KB. Move detail into the doc of a row under this one.`,
    );
  }
  const parts = splitDoc(body);
  const [record] = await sql.query<DocRecord>(
    `insert into docs (row_id, version, body, plan_done, plan_total, written_by)
     values ($1, $2, $3, $4, $5, $6)
     returning *`,
    [rowId, version, body, parts.planDone, parts.planTotal, by],
  );
  await sql.query(`update rows set updated_at = now(), updated_by = coalesce($2, updated_by) where id = $1`, [rowId, by]);
  return toDoc(record);
}

/** Lock the row, then read its newest doc, so two writers cannot both build on the same version. */
async function lockedDoc(sql: Sql, rowId: string): Promise<Doc | null> {
  await lockRow(sql, rowId);
  return latestDoc(sql, rowId);
}

/** Replaces a row's doc. The old text stays as an earlier version. */
export async function writeDoc(
  db: Db,
  input: { row: string; body: string; ifVersion?: number; by?: string | null },
): Promise<Doc> {
  const doc = await db.tx(async (sql) => {
    const current = await lockedDoc(sql, input.row);
    const version = current?.version ?? 0;
    if (input.ifVersion !== undefined && input.ifVersion !== version) {
      throw new UserError(
        `The doc of "${input.row}" is at version ${version}, not ${input.ifVersion}. Someone wrote it since you read it: read the row again and redo your change on what is there now.`,
      );
    }
    return saveDoc(sql, input.row, version + 1, input.body, emptyToNull(input.by) ?? null);
  });
  announceText(input.row);
  return doc;
}

function countOf(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/**
 * Changes one exact piece of a row's doc, or adds text at its end when `old`
 * is left out. This is how a thread ticks a plan line or adds one to its
 * parent's plan without rewriting the doc.
 */
export async function editDoc(
  db: Db,
  input: { row: string; old?: string; new: string; by?: string | null },
): Promise<Doc> {
  const doc = await db.tx(async (sql) => {
    const current = await lockedDoc(sql, input.row);
    const body = current?.body ?? "";
    let next: string;
    if (input.old === undefined || input.old === "") {
      if (input.new.trim() === "") throw new UserError("There is nothing to add: new is empty.");
      next = body.trim() === "" ? input.new : `${body.replace(/\s+$/, "")}\n\n${input.new}`;
    } else {
      const found = countOf(body, input.old);
      if (found === 0) {
        throw new UserError(
          `The text in old was not found in the doc of "${input.row}". It has to match exactly, spaces and line breaks included. Read the row again and copy the text from there.`,
        );
      }
      if (found > 1) {
        throw new UserError(
          `The text in old is in the doc of "${input.row}" ${found} times. Include more of the text around it so it matches one place only.`,
        );
      }
      next = body.replace(input.old, () => input.new);
      if (next === body) throw new UserError("old and new are the same, so nothing would change.");
    }
    return saveDoc(sql, input.row, (current?.version ?? 0) + 1, next, emptyToNull(input.by) ?? null);
  });
  announceText(input.row);
  return doc;
}
