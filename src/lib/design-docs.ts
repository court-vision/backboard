import { z } from "zod";

import type { Db, Sql } from "./db";
import { checkFields, docOf, fileWith, oneLine, openFile, yesOrNo } from "./front-matter";
import { announceText } from "./live";
import { changed, checkId, freeId, lockTree, MAX_DOC_BYTES, nameOf } from "./store";
import { UserError } from "./user-error";

/**
 * The docs a row has beside its file: a design, a spec, a report, the notes of a review. A row's file
 * is read by every thread under the row, so what is long and read only when it is needed has a place
 * of its own here. It is called a design doc in the code and in what threads are told, because "doc"
 * there is the text of a row's file.
 *
 * It is a markdown file like a row's, with fields of its own (SCHEMA below). Every change of it is a
 * change of that file and is kept as a version, and `design_docs` is an index of the newest ones. It
 * belongs to one row, and its address stays the same when it is moved to another.
 */

const SCHEMA = z.strictObject({
  title: oneLine.min(1, "is empty, and a doc needs one"),
  about: oneLine.min(1, "is empty. Say in a line what the doc is and whether it still holds, so that a thread knows if it has to read it"),
  row: oneLine.min(1, "is empty. It is the id of the row that the doc belongs to"),
  archived: yesOrNo,
});
type Fields = { title: string; about: string; rowId: string; archived: boolean };
const EMPTY = { title: "", about: "", row: "", archived: "" };

export type DesignDoc = Fields & {
  id: string;
  /** Its newest version. */
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
};
/** One version of a doc's file. */
export type DesignDocVersion = { version: number; writtenAt: string; writtenBy: string | null };
/** A version with its file, and what that file says of itself: an older one may have had another title. */
export type ShownVersion = DesignDocVersion & { body: string; title: string; about: string };
export type DesignDocRead = { doc: DesignDoc; /** The version that was asked for, or the newest. */ shown: ShownVersion };

/** The largest file a shell may send: a doc of the largest size, with the lines that fetchedFile adds. */
export const MAX_SENT_BYTES = MAX_DOC_BYTES + 1_000;

type DocRecord = {
  id: string;
  row_id: string;
  title: string;
  about: string;
  archived: boolean;
  version: number;
  created_at: Date | string;
  updated_at: Date | string;
  updated_by: string | null;
};
type VersionRecord = { version: number; body: string; written_at: Date | string; written_by: string | null };

const iso = (value: Date | string) => new Date(value).toISOString();
const toDoc = (r: DocRecord): DesignDoc => ({
  id: r.id,
  rowId: r.row_id,
  title: r.title,
  about: r.about,
  archived: r.archived,
  version: r.version,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
  updatedBy: r.updated_by,
});
const toVersion = (r: Omit<VersionRecord, "body">): DesignDocVersion => ({ version: r.version, writtenAt: iso(r.written_at), writtenBy: r.written_by });
const toShown = (r: VersionRecord): ShownVersion => {
  const { title, about } = fieldsIn(openFile(r.body).raw, null);
  return { ...toVersion(r), body: r.body, title, about };
};

/** Every doc, without its text, the one that changed last first. */
export async function listDesignDocs(db: Sql, { includeArchived = false } = {}): Promise<DesignDoc[]> {
  const records = await db.query<DocRecord>(`select * from design_docs where $1 or not archived order by updated_at desc, id`, [includeArchived]);
  return records.map(toDoc);
}

/** The docs of each row, by the row's id, in the order they were given. */
export function docsByRow(docs: DesignDoc[]): Map<string, DesignDoc[]> {
  const byRow = new Map<string, DesignDoc[]>();
  for (const doc of docs) byRow.set(doc.rowId, [...(byRow.get(doc.rowId) ?? []), doc]);
  return byRow;
}

export async function readDesignDoc(db: Sql, id: string, version?: number): Promise<DesignDocRead> {
  const [record] = await db.query<DocRecord>(`select * from design_docs where id = $1`, [id]);
  if (!record) throw new UserError(`There is no doc "${id}". Call read on a row to see its docs, or search.`);
  const [found] = await db.query<VersionRecord>(`select * from design_doc_versions where doc_id = $1 and version = $2`, [id, version ?? record.version]);
  if (!found) throw new UserError(`The doc "${id}" has no version ${version}. Its newest version is ${record.version}.`);
  return { doc: toDoc(record), shown: toShown(found) };
}

/** Every version of a doc, newest first, without the text. */
export async function designDocVersions(db: Sql, id: string): Promise<DesignDocVersion[]> {
  const records = await db.query<VersionRecord>(`select version, written_at, written_by from design_doc_versions where doc_id = $1 order by version desc`, [id]);
  return records.map(toVersion);
}

/** The files of the given versions of docs. */
export async function designDocBodies(db: Sql, wanted: { id: string; version: number }[]): Promise<{ id: string; version: number; body: string }[]> {
  if (wanted.length === 0) return [];
  return db.query(
    `select d.doc_id as id, d.version, d.body
       from design_doc_versions d
       join jsonb_to_recordset($1::jsonb) as want(id text, version integer) on want.id = d.doc_id and want.version = d.version`,
    [JSON.stringify(wanted)],
  );
}

/** The text of a doc as the screen shows it and a search finds it: without its fields, and without a first heading that only says the title again. */
export function shownText(file: string, title: string): string {
  const text = docOf(file).trim();
  const [first] = text.split("\n", 1);
  return /^#[ \t]/.test(first) && first.replace(/^#[ \t]+|([ \t]+#+)?[ \t]*$/g, "") === title ? text.slice(first.length).trim() : text;
}

/**
 * The file a thread's shell fetches. It opens with two lines more than is stored: which doc it is, and
 * which version. The shell sends the same file back, changed, and by these lines it is known what it
 * is a change of.
 */
export const fetchedFile = ({ doc, shown }: DesignDocRead): string => shown.body.replace(/^---\n/, `---\ndoc: ${doc.id}\nversion: ${shown.version}\n`);

export type SavedDoc = DesignDocRead & { made: boolean };

/** Writes a doc's file as its next version, and brings the index up to it. Nothing else writes a doc. The caller holds the tree lock. */
async function save(sql: Sql, id: string, now: DesignDoc | null, { fields, text }: { fields: Fields; text: string }, by: string | null): Promise<SavedDoc> {
  const { title, about, rowId, archived } = fields;
  const body = fileWith({ title, about, row: rowId, archived: archived ? "true" : "" }, text);
  if (Buffer.byteLength(body, "utf8") > MAX_DOC_BYTES) throw new UserError(`The doc would be over ${MAX_DOC_BYTES / 1000} KB. Make two of it.`);
  if (rowId !== now?.rowId && (await sql.query(`select 1 from rows where id = $1`, [rowId])).length === 0) {
    throw new UserError(`The row "${rowId}" does not exist. Call tree to see the rows.`);
  }
  const [record] = await sql.query<DocRecord>(
    `insert into design_docs (id, row_id, title, about, archived, version, updated_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (id) do update set
       row_id = excluded.row_id, title = excluded.title, about = excluded.about, archived = excluded.archived, version = excluded.version,
       updated_at = now(), updated_by = excluded.updated_by
     returning *`,
    [id, rowId, title, about, archived, (now?.version ?? 0) + 1, by],
  );
  const [version] = await sql.query<VersionRecord>(
    `insert into design_doc_versions (doc_id, version, body, written_by) values ($1, $2, $3, $4) returning *`,
    [id, record.version, body, by],
  );
  return { doc: toDoc(record), shown: toShown(version), made: now === null };
}

/** Runs one change of a doc, alone, and tells the open screens of it once it can be read. */
async function change(db: Db, make: (sql: Sql) => Promise<SavedDoc>): Promise<SavedDoc> {
  const made = await db.tx(async (sql) => {
    await lockTree(sql);
    return make(sql);
  });
  announceText(made.doc.rowId);
  return made;
}

/** The fields a file gives, over the ones that are `kept` where it gives none. */
function fieldsIn(raw: Map<string, string> | null, kept: DesignDoc | null): Fields {
  const before = kept ? { title: kept.title, about: kept.about, row: kept.rowId, archived: kept.archived ? "true" : "" } : EMPTY;
  const { title, about, row, archived } = checkFields(SCHEMA, "doc", { ...before, ...Object.fromEntries(raw ?? []) });
  return { title, about, rowId: row, archived };
}

/**
 * Keeps a file that a thread's shell sent. One that says no version is a new doc. One that was fetched
 * says which version it was, so that it cannot bury what another thread has saved since.
 */
export async function sendDesignDoc(db: Db, file: string, by: string | null): Promise<SavedDoc> {
  if (file.trim() === "") throw new UserError("Nothing was sent. Send the file itself as the body of the request.");
  const { raw, text } = openFile(file);
  if (raw === null) {
    throw new UserError("The file has to open with its fields: a line of ---, then title:, about: and row:, each on a line of its own, then another line of ---. The text of the doc goes under them.");
  }
  const id = raw.get("doc") || undefined;
  const version = raw.get("version") || undefined;
  raw.delete("doc");
  raw.delete("version");
  if (version !== undefined && !/^\d{1,9}$/.test(version)) throw new UserError("The field version is the number of the version you fetched.");
  return change(db, async (sql) => {
    const [now] = id === undefined ? [] : (await sql.query<DocRecord>(`select * from design_docs where id = $1`, [id])).map(toDoc);
    if (!now) {
      if (version !== undefined) throw new UserError(`There is no doc "${id ?? ""}", so there is no version ${version} of it. For a new doc leave the line with its version out.`);
      if (id !== undefined) checkId(id);
      const fields = fieldsIn(raw, null);
      return save(sql, id ?? (await freeId(sql, "design_docs", fields.title)), null, { fields, text }, nameOf(by));
    }
    if (version === undefined) throw new UserError(`The doc "${now.id}" is there already, at version ${now.version}. Fetch it and change that file, so that you do not write over what another thread saved.`);
    if (Number(version) !== now.version) {
      throw new UserError(`The doc "${now.id}" is at version ${now.version}, and your file is a change of version ${version}. Fetch it again, to a file with a new name, and redo your change on what is there now.`);
    }
    return save(sql, now.id, now, { fields: fieldsIn(raw, now), text }, nameOf(by));
  });
}

/** Changes one exact piece of a doc's file, a field too, or adds text at its end when `old` is left out. */
export async function editDesignDoc(db: Db, input: { doc: string; old?: string; new: string; by?: string | null }): Promise<SavedDoc> {
  return change(db, async (sql) => {
    const { doc, shown } = await readDesignDoc(sql, input.doc);
    const { raw, text } = openFile(changed(shown.body, input, doc.id));
    return save(sql, doc.id, doc, { fields: fieldsIn(raw, raw ? null : doc), text }, nameOf(input.by));
  });
}
