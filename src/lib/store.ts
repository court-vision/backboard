import type { Db, Sql } from "./db";
import { splitDoc } from "./doc";
import { fileOf, readFile, type Fields } from "./front-matter";
import { announceText } from "./live";
import { changeSteps, hisSteps, isHis, planSteps, type HisStep, type StepChange } from "./plan";
import { isDone } from "./sections";
import { UserError } from "./user-error";

/**
 * Reading and writing rows. The connector's calls and the screen both go
 * through here, so there is one place that touches the tables.
 *
 * A row is a file: markdown that opens with the row's fields (front-matter.ts),
 * with its doc under them. Every change of a row, a thread's or the owner's, is
 * a change of that file, and `save` keeps each as a new version in `docs`. The
 * columns of `rows` are an index of the newest version, for the list to be read
 * without the files. Two things about a row are not in its file: its id, which
 * is the file's name, and its place among the rows beside it.
 */

export type Row = Fields & {
  id: string;
  /** The steps of its plan that are on the owner. */
  onYou: HisStep[];
  position: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
};

/** A row as the list shows it: where it sits, and its doc's plan counts. */
export type TreeRow = Row & {
  depth: number;
  childCount: number;
  version: number;
  planDone: number;
  planTotal: number;
};

/** How a version of a file came to be: written by a thread, saved by the owner on the screen, or saved by him to take back what he had saved. */
export type Made = "thread" | "owner" | "undo" | "backboard";

/** One version of a row's file. */
export type Doc = {
  rowId: string;
  version: number;
  body: string;
  planDone: number;
  planTotal: number;
  writtenAt: string;
  writtenBy: string | null;
  made: Made;
};

export type RowWithDoc = { row: Row; doc: Doc };

export type RowRead = RowWithDoc & {
  /** The rows above this one, top first, each with its doc. */
  above: RowWithDoc[];
  children: TreeRow[];
};

export const MAX_DOC_BYTES = 400_000;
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
export async function lockTree(sql: Sql): Promise<void> {
  await sql.query("select pg_advisory_xact_lock($1)", [TREE_LOCK]);
}

type RowRecord = {
  id: string;
  parent_id: string | null;
  title: string;
  status: string;
  waiting_on: string | null;
  asks: unknown;
  thread_url: string | null;
  position: number;
  archived: boolean;
  created_at: Date | string;
  updated_at: Date | string;
  updated_by: string | null;
};

type DocRecord = {
  row_id: string;
  version: number;
  body: string;
  plan_done: number;
  plan_total: number;
  written_at: Date | string;
  written_by: string | null;
  made: Made;
};

const iso = (value: Date | string) => new Date(value).toISOString();

/** A jsonb value as the driver gave it: already parsed, or still text. */
const parsed = (value: unknown): unknown => (typeof value === "string" ? JSON.parse(value) : value);

function toRow(r: RowRecord): Row {
  return {
    id: r.id,
    ...fieldsIn(r),
    onYou: parsed(r.asks) as HisStep[],
    position: Number(r.position),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    updatedBy: r.updated_by,
  };
}

const fieldsIn = (r: RowRecord): Fields => ({
  title: r.title,
  status: r.status,
  waitingOn: r.waiting_on,
  threadUrl: r.thread_url,
  parentId: r.parent_id,
  archived: r.archived,
});

function toDoc(d: DocRecord): Doc {
  return {
    rowId: d.row_id,
    version: d.version,
    body: d.body,
    planDone: d.plan_done,
    planTotal: d.plan_total,
    writtenAt: iso(d.written_at),
    writtenBy: d.written_by,
    made: d.made,
  };
}

const LATEST_DOCS = `select distinct on (row_id) * from docs order by row_id, version desc`;

/**
 * Every row in the order the list shows them: each parent followed by its
 * children. An archived row is left out along with everything under it.
 */
export async function listRows(db: Sql, options: { includeArchived?: boolean } = {}): Promise<TreeRow[]> {
  const records = await db.query<RowRecord & { version: number; plan_done: number; plan_total: number }>(
    `select r.*, d.version, d.plan_done, d.plan_total
       from rows r
       join (${LATEST_DOCS}) d on d.row_id = r.id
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
        version: record.version,
        planDone: record.plan_done,
        planTotal: record.plan_total,
      });
      walk(record.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

async function latestDoc(db: Sql, rowId: string): Promise<Doc> {
  const [record] = await db.query<DocRecord>(
    `select * from docs where row_id = $1 order by version desc limit 1`,
    [rowId],
  );
  if (!record) throw new Error(`The row "${rowId}" has no file.`);
  return toDoc(record);
}

/** The given versions of files. */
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

/** One stored version of a row's file, or null when there is no such version. */
export async function docAt(db: Sql, rowId: string, version: number): Promise<Doc | null> {
  const [record] = await db.query<DocRecord>(`select * from docs where row_id = $1 and version = $2`, [
    rowId,
    version,
  ]);
  return record ? toDoc(record) : null;
}

/** Every stored version of a row's file, newest first, without the text. */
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
  // A save never stores a loop. If the data holds one anyway, say so instead of reading it round and round.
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

function slug(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return base || "untitled";
}

/** Reads a row and holds it until the transaction ends, so two writers land one after the other. */
async function lockRow(sql: Sql, id: string): Promise<{ row: Row; doc: Doc }> {
  const [record] = await sql.query<RowRecord>(`select * from rows where id = $1 for update`, [id]);
  if (!record) throw new UserError(`The row "${id}" does not exist. Call tree to see the rows.`);
  return { row: toRow(record), doc: await latestDoc(sql, id) };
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

/** Where a row lands among its siblings: after one of them, first when `after` is empty, or last. The caller holds the tree lock. */
async function place(
  sql: Sql,
  parent: string | null,
  self: string | null,
  after: string | undefined,
): Promise<number> {
  const siblings = await sql.query<{ id: string; position: number }>(
    `select id, position from rows
      where parent_id is not distinct from $1 and id is distinct from $2
      order by position, created_at, id`,
    [parent, self],
  );
  const positions = siblings.map((s) => Number(s.position));
  if (after) {
    const index = siblings.findIndex((s) => s.id === after);
    if (index === -1) {
      throw new UserError(`"${after}" is not a row beside this one, so it cannot be placed after it.`);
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
  if (after === "") return positions.length ? positions[0] - 1 : 1;
  return positions.length ? positions[positions.length - 1] + 1 : 1;
}

/** What a save did: the row and its file as they are now, and the version it was made from, if there was one. */
export type Saved = { row: Row; doc: Doc; before: Doc | null };

/**
 * Writes a row's file as its next version, and brings the index in `rows` up to it. Every change of
 * a row goes through here: nothing else writes what its file says. The caller holds the tree lock.
 */
async function save(
  sql: Sql,
  id: string,
  now: { row: Row; doc: Doc } | null,
  file: { fields: Fields; text: string },
  how: { by: string | null; made: Made; after?: string },
): Promise<Saved> {
  const body = fileOf(file.fields, file.text);
  if (Buffer.byteLength(body, "utf8") > MAX_DOC_BYTES) {
    throw new UserError(`The file would be over ${MAX_DOC_BYTES / 1000} KB. Move detail into a doc of this row: call doc.`);
  }
  const { parentId } = file.fields;
  const moved = now === null || now.row.parentId !== parentId;
  if (moved && parentId !== null) {
    const found = await sql.query(`select 1 from rows where id = $1`, [parentId]);
    if (found.length === 0) throw new UserError(`The parent row "${parentId}" does not exist. Call tree to see the rows.`);
    if (now && (await isUnder(sql, parentId, id))) throw new UserError("A row cannot be moved under itself or under a row beneath it.");
  }
  const position = moved || how.after !== undefined ? await place(sql, parentId, now && id, how.after) : now.row.position;
  const { title, status, waitingOn, threadUrl, archived } = file.fields;
  const [row] = await sql.query<RowRecord>(
    `insert into rows (id, parent_id, title, status, waiting_on, thread_url, archived, asks, position, updated_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
     on conflict (id) do update set
       parent_id = excluded.parent_id, title = excluded.title, status = excluded.status, waiting_on = excluded.waiting_on,
       thread_url = excluded.thread_url, archived = excluded.archived, asks = excluded.asks, position = excluded.position,
       updated_at = now(), updated_by = coalesce(excluded.updated_by, rows.updated_by)
     returning *`,
    [id, parentId, title, status, waitingOn, threadUrl, archived, JSON.stringify(hisSteps(body)), position, how.by],
  );
  const { planDone, planTotal } = splitDoc(body);
  const [doc] = await sql.query<DocRecord>(
    `insert into docs (row_id, version, body, plan_done, plan_total, written_by, made)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning *`,
    [id, (now?.doc.version ?? 0) + 1, body, planDone, planTotal, how.by, how.made],
  );
  return { row: toRow(row), doc: toDoc(doc), before: now?.doc ?? null };
}

/** Runs one change of a row, alone, and tells the open screens of it once it can be read. */
async function change<T extends { row: Row } | null>(db: Db, make: (sql: Sql) => Promise<T>): Promise<T> {
  const made = await db.tx(async (sql) => {
    await lockTree(sql);
    return make(sql);
  });
  if (made) announceText(made.row.id);
  return made;
}

export const nameOf = (by: string | null | undefined) => by?.trim() || null;

/**
 * Writes the whole of a row's file. A row that is not there yet is made. For one that is, the version
 * the thread read has to be given, so that it cannot bury what the owner or another thread has saved
 * since. Fields that the file leaves out stay as they are.
 */
export async function writeFile(
  db: Db,
  input: { row?: string; body: string; ifVersion?: number; /** Put the row right after this one beside it, or first when it is empty. */ after?: string; by?: string | null },
): Promise<Saved> {
  return change(db, async (sql) => {
    const how = { by: nameOf(input.by), made: "thread" as const, after: input.after };
    const id = input.row?.trim();
    const exists = id !== undefined && (await sql.query(`select 1 from rows where id = $1`, [id])).length > 0;
    if (!exists) {
      if (input.ifVersion) throw new UserError(`The row "${id}" does not exist, so there is no version ${input.ifVersion} of it. Call tree to see the rows.`);
      if (id !== undefined) checkId(id);
      const file = readFile(input.body, null);
      return save(sql, id ?? (await freeId(sql, "rows", file.fields.title)), null, file, how);
    }
    const now = await lockRow(sql, id);
    if (input.ifVersion === undefined) {
      throw new UserError(`The row "${id}" is there already, at version ${now.doc.version}. Read it, and give the version you read as if_version, so that you do not write over what the owner or another thread saved since.`);
    }
    if (input.ifVersion !== now.doc.version) {
      throw new UserError(`"${id}" is at version ${now.doc.version}, not ${input.ifVersion}. Someone saved it since you read it: read the row again and redo your change on what is there now.`);
    }
    return save(sql, id, now, readFile(input.body, now.row), how);
  });
}

export function checkId(id: string): void {
  if (!ID_SHAPE.test(id)) throw new UserError("An id is lowercase letters, digits and hyphens, at most 63 characters.");
}

/** An id for a new row, or a new design doc, from its title. */
export async function freeId(sql: Sql, table: "rows" | "design_docs", title: string): Promise<string> {
  const base = slug(title);
  let id = base;
  for (let n = 2; (await sql.query(`select 1 from ${table} where id = $1`, [id])).length; n += 1) id = `${base}-${n}`;
  return id;
}

function countOf(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/**
 * A file with one exact piece of it replaced, or with text added at its end when `old` is left out.
 * `name` is the file's, for a caller who got it wrong.
 */
export function changed(body: string, { old, new: to }: { old?: string; new: string }, name: string): string {
  if (old === undefined || old === "") {
    if (to.trim() === "") throw new UserError("There is nothing to add: new is empty.");
    return `${body.trimEnd()}\n\n${to}`;
  }
  const found = countOf(body, old);
  if (found === 0) {
    throw new UserError(`The text in old was not found in "${name}". It has to match exactly, spaces and line breaks included. Read it again and copy the text from there.`);
  }
  if (found > 1) {
    throw new UserError(`The text in old is in "${name}" ${found} times. Include more of the text around it so it matches one place only.`);
  }
  const next = body.replace(old, () => to);
  if (next === body) throw new UserError("old and new are the same, so nothing would change.");
  return next;
}

/**
 * Changes one exact piece of a row's file, or adds text at its end when `old`
 * is left out. This is how a thread sets a status, ticks a step or adds one to
 * its parent's plan without writing the whole file.
 */
export async function editFile(db: Db, input: { row: string; old?: string; new: string; by?: string | null }): Promise<Saved> {
  return change(db, async (sql) => {
    const now = await lockRow(sql, input.row);
    return save(sql, input.row, now, readFile(changed(now.doc.body, input, input.row), now.row, { whole: true }), { by: nameOf(input.by), made: "thread" });
  });
}

/* ---- what the owner saves from the screen -------------------------------- */

const onScreen = (by: string) => `${by} (on the screen)`;
/** The words his saves put in a row's status. */
const DONE = "Done";
const ON_YOU = "On you";
/** For a row that said "On you" once nothing is on him and something is left for its thread. */
export const ANSWERED = "Answered";
export const saysOnYou = (status: string) => status.trim().toLowerCase() === ON_YOU.toLowerCase();

/**
 * Saves what the owner did with his steps on a row: each ticked or not, with a note or without, all
 * as one version. A step that a thread has changed or taken out since he saw it is left alone and
 * comes back in `missed`, so that the screen can give him his note back.
 *
 * The row then says what follows from its own plan. Once he has ticked the last open step, whoever's
 * the others were, the work is done, and so is the row. A row that only waited for him says that he
 * has answered. A tick he takes back puts such a row on him again.
 */
export async function saveSteps(
  db: Db,
  input: { row: string; changes: StepChange[]; by: string; /** The day it is where he is. */ day: string },
): Promise<{ row: Row; missed: StepChange[]; finished: boolean }> {
  const made = await db.tx(async (sql) => {
    await lockTree(sql);
    const now = await lockRow(sql, input.row);
    const { fields, text } = readFile(now.doc.body, now.row);
    const next = changeSteps(text, input.changes, `${input.by}, ${input.day}`);
    if (!next.changed) return { row: now.row, missed: next.missed, finished: false, changed: false };

    const open = planSteps(next.text).filter((step) => !step.done);
    const his = open.some(isHis);
    const finished = next.ticked && open.length === 0 && !isDone(fields.status) && !(await somethingLeft(sql, input.row));
    if (finished) Object.assign(fields, { status: DONE, waitingOn: null });
    else if (!his && saysOnYou(fields.status)) fields.status = ANSWERED;
    else if (next.unticked && (isDone(fields.status) || fields.status === ANSWERED)) fields.status = ON_YOU;
    const { row } = await save(sql, input.row, now, { fields, text: next.text }, { by: onScreen(input.by), made: "owner" });
    return { row, missed: next.missed, finished, changed: true };
  });
  if (made.changed) announceText(input.row);
  return { row: made.row, missed: made.missed, finished: made.finished };
}

/** The same rows, each after the ones under it: saved in this order, a row that waits only for those is done as well. */
export async function innerFirst<T extends { row: string }>(db: Sql, rows: T[]): Promise<T[]> {
  if (rows.length < 2) return rows;
  const place = new Map((await listRows(db, { includeArchived: true })).map((row, at) => [row.id, at]));
  return rows.toSorted((a, b) => (place.get(b.row) ?? -1) - (place.get(a.row) ?? -1));
}

/** Whether a row whose plan is done has work left all the same: in its merge chain, or in a row anywhere under it. */
async function somethingLeft(sql: Sql, id: string): Promise<boolean> {
  const left = await sql.query(
    `with recursive under as (
       select id, status from rows where parent_id = $1 and not archived
       union all
       select rows.id, rows.status from rows join under on rows.parent_id = under.id where not rows.archived
     )
     select 1 from under where lower(btrim(status)) <> 'done'
     union all
     select 1 from chain_steps where row_id = $1 and state <> 'done'`,
    [id],
  );
  return left.length > 0;
}

/**
 * The owner's word that a row is done, whatever its plan says: its status becomes Done, and what is
 * on him is ticked. The open steps of the thread stay open. `undo` takes back what he saved last, by
 * saving the version before it again, and there is one only while his is the newest version.
 *
 * Both close or bring back the row as he saw it, so `seen` is the version on his page. When the row
 * has another one by now nothing is done, and the answer is false.
 */
export async function ownerMove(db: Db, input: { row: string; move: "done" | "undo"; seen: number; by: string }): Promise<boolean> {
  const made = await change(db, async (sql) => {
    const now = await lockRow(sql, input.row);
    if (now.doc.version !== input.seen) return null;
    if (input.move === "undo") {
      const before = now.doc.made === "owner" ? await docAt(sql, input.row, now.doc.version - 1) : null;
      return before && save(sql, input.row, now, readFile(before.body, now.row), { by: onScreen(input.by), made: "undo" });
    }
    const { fields, text } = readFile(now.doc.body, now.row);
    if (isDone(fields.status)) return null;
    const next = changeSteps(text, now.row.onYou.map(({ key }) => ({ key, done: true, note: "" })), "");
    return save(sql, input.row, now, { fields: { ...fields, status: DONE, waitingOn: null }, text: next.text }, { by: onScreen(input.by), made: "owner" });
  });
  return made !== null;
}

/** The versions of a row's file that the owner saved on the screen, newest first, each with what it changed. */
export async function ownerSaves(db: Sql, rowId: string, most: number, upTo?: number): Promise<{ version: number; at: string; by: string | null; before: string; after: string; undo: boolean }[]> {
  const records = await db.query<DocRecord & { before: string }>(
    `select d.*, b.body as before from docs d
       join docs b on b.row_id = d.row_id and b.version = d.version - 1
      where d.row_id = $1 and d.made in ('owner', 'undo') and ($3::int is null or d.version <= $3)
      order by d.version desc limit $2`,
    [rowId, most, upTo ?? null],
  );
  return records.map((r) => ({ version: r.version, at: iso(r.written_at), by: r.written_by, before: r.before, after: r.body, undo: r.made === "undo" }));
}
