import { readChain } from "../chain";
import type { Db } from "../db";
import type { Fields } from "../front-matter";
import { heldUp } from "../on-you";
import { editFile, readRow, writeFile } from "../store";

export type NewRow = Partial<Omit<Fields, "title">> & { id: string; title: string; /** The doc under the fields. */ doc?: string };

/** Makes a row, the way a thread does: by writing its file. */
export const makeRow = (db: Db, { id, title, status = "Not started", waitingOn, threadUrl, parentId, archived, doc = "" }: NewRow) =>
  writeFile(db, {
    row: id,
    body: `---\ntitle: ${title}\nstatus: ${status}\nwaiting_on: ${waitingOn ?? ""}\nthread: ${threadUrl ?? ""}\nparent: ${parentId ?? ""}\narchived: ${archived ?? false}\n---\n\n${doc}`,
  });

/** Replaces the doc of a row and leaves its fields. */
export const writeDoc = async (db: Db, row: string, doc: string) => writeFile(db, { row, body: doc, ifVersion: (await readRow(db, row)).doc.version });

/** Changes one field of a row. */
export async function setField(db: Db, row: string, name: string, value: string) {
  const { body } = (await readRow(db, row)).doc;
  const line = body.split("\n").find((one) => one.startsWith(`${name}:`));
  return line === undefined ? editFile(db, { row, old: "\n---\n", new: `\n${name}: ${value}\n---\n` }) : editFile(db, { row, old: `${line}\n`, new: `${name}: ${value}\n` });
}

/** All that a row has on the owner, but for a merge chain to start: his steps, then what holds up its chain. */
export async function onOwner(db: Db, row: string): Promise<string[]> {
  return [...(await readRow(db, row)).row.onYou.map((step) => step.text), ...heldUp((await readChain(db, row)) ?? undefined)];
}
