import { createHash } from "node:crypto";

import { readAsk } from "./asks";
import { prName, readChains, type Step } from "./chain";
import { HELD } from "./chain-status";
import type { Sql } from "./db";
import { designDocBodies, docsByRow, listDesignDocs, shownText, type DesignDoc } from "./design-docs";
import { docBlocks, splitDoc, TASK } from "./doc";
import { countOnYou } from "./on-you";
import { SearchIndex, SECTION, type Piece, type Place, type Query, type Result, type RowText } from "./search";
import { docBodies, listRows, type TreeRow } from "./store";
import type { Wait } from "./waits";

/**
 * The text a search looks in, read from the database: everything a row says. That is its title, what
 * it waits on, the newest version of its doc with its plan, and the pull requests and waits of its
 * merge chain. A design doc beside it is searched as a thing of its own, under that row.
 *
 * The rows are read each time it is asked for, so it is never older than they are. The docs are most
 * of it, and a stored version of a doc never changes, so each is read and taken apart once.
 */

/** One row's text, and a stamp that is another one whenever the text is. */
export type StampedText = { stamp: string; text: RowText };

/** What a screen is sent for a row or a design doc: the stamp, and the text only when the screen does not have that one. `id` is what keyOf says. */
export type TextUpdate = { id: string; stamp: string; text?: RowText };
/** What brings a screen's copy up to date (api/text), and where the telling of changes stood when it was read (lib/live). */
export type TextAnswer = { mark: string; rows: TextUpdate[] };

/** The name of a text among all of them. A row's is its id. A doc may have the same id as a row, so its name has a "/", which no id has. */
export const keyOf = ({ doc, row }: { doc?: true; row: { id: string } }): string => (doc ? `doc/${row.id}` : row.id);

type Held = {
  /** The pieces of each doc, a row's and a design doc, by the same names. */
  docs: Map<string, { version: number; pieces: Piece[] }>;
  /** The index of the text as it was at the last search, and the stamps it was made from. */
  index?: { stamps: string; made: SearchIndex };
};

// Next.js bundles each route on its own, so a variable of this module could exist more than once in
// the process. The one on globalThis does not.
const holder = globalThis as typeof globalThis & { __backboardText?: WeakMap<Sql, Held> };

function heldFor(db: Sql): Held {
  const all = (holder.__backboardText ??= new WeakMap());
  const held = all.get(db) ?? { docs: new Map() };
  all.set(db, held);
  return held;
}

type Version = { id: string; version: number };

/**
 * The pieces of each of these docs, by its id. One that is held in the version that is wanted is not
 * read again. `read` gives the text of the others, and `name` is what they are held under.
 */
async function piecesOf(held: Held["docs"], name: (id: string) => string, wanted: Version[], read: (missing: Version[]) => Promise<(Version & { pieces: Piece[] })[]>): Promise<Map<string, Piece[]>> {
  // They are not looked up in what is held once the missing ones have arrived: another reading may have
  // put a newer or an older version there.
  const docs = new Map<string, Piece[]>();
  const missing: Version[] = [];
  for (const { id, version } of wanted) {
    const doc = held.get(name(id));
    if (doc?.version === version) docs.set(id, doc.pieces);
    else missing.push({ id, version });
  }
  for (const { id, version, pieces } of missing.length ? await read(missing) : []) {
    docs.set(id, pieces);
    held.set(name(id), { version, pieces });
  }
  return docs;
}

const rowDocs = (db: Sql, held: Held["docs"], rows: TreeRow[]) =>
  piecesOf(held, (id) => keyOf({ row: { id } }), rows, async (missing) => {
    const bodies = await docBodies(db, missing.map(({ id, version }) => ({ rowId: id, version })));
    return bodies.map(({ rowId, version, body }) => ({ id: rowId, version, pieces: docPieces(body) }));
  });

const designDocs = (db: Sql, held: Held["docs"], docs: DesignDoc[]) =>
  piecesOf(held, (id) => keyOf({ doc: true, row: { id } }), docs, async (missing) => {
    const titles = new Map(docs.map(({ id, title }) => [id, title]));
    return (await designDocBodies(db, missing)).map(({ id, version, body }) => ({ id, version, pieces: textPieces(shownText(body, titles.get(id)!)) }));
  });

/** The pieces of a design doc's text. It has no plan: a checklist in it is text like the rest. */
const textPieces = (text: string): Piece[] =>
  docBlocks(text).map(({ line, section, heading, text, source }) => ({
    label: heading ? SECTION : (section ?? "Doc"),
    text,
    ...(source === text ? {} : { source }),
    under: section ?? "",
    place: { part: "doc", at: line },
  }));

function docPieces(body: string): Piece[] {
  const parts = splitDoc(body);
  return ([["plan", "Plan"], ["doc", null]] as const).flatMap(([part, heading]) => {
    const text = part === "doc" ? parts.rest : parts[part];
    return (text ? docBlocks(text) : []).map((block) => {
      const section = heading ?? block.section;
      const state = block.ticked === null ? "" : block.ticked ? ", done" : ", not done";
      // A step that is the owner's is without the word that says what it asks, or a search for "press"
      // or "try" would find every one of a kind. While it is open it is under the screen's name for it.
      const his = part === "plan" && block.ticked !== null && readAsk(block.text).kind !== null;
      const text = his ? readAsk(block.text).words : block.text;
      const source = his ? readAsk(block.source.replace(TASK, "")).words : block.source;
      return {
        label: block.heading ? SECTION : his && !block.ticked ? "On you" : `${section ?? "Doc"}${state}`,
        text,
        ...(source === text ? {} : { source }),
        under: section ?? "",
        place: { part, at: block.line },
      };
    });
  });
}

function rowPieces(row: TreeRow, steps: Step[], waits: Wait[]): Piece[] {
  const plain = (part: Place["part"], label: string, texts: string[]): Piece[] => texts.map((text, at) => ({ label, text, under: "", place: { part, at } }));
  return [
    ...plain("waiting", "Waiting on", row.waitingOn ? [row.waitingOn] : []),
    ...plain("step", "Pull request", steps.map((step) => [prName(step), step.title, step.summary, HELD.includes(step.state) && step.note].filter(Boolean).join(" · "))),
    ...plain("wait", "Wait in the merge chain", waits.map((wait) => [wait.event, wait.chain?.title, wait.why].filter(Boolean).join(" · "))),
  ];
}

/** The text of every row in the order of the list, each followed by its design docs. Archived ones too. */
export async function searchText(db: Sql): Promise<StampedText[]> {
  const held = heldFor(db).docs;
  const [rows, chains, beside] = await Promise.all([listRows(db, { includeArchived: true }), readChains(db), listDesignDocs(db, { includeArchived: true })]);
  const [docs, designs] = await Promise.all([rowDocs(db, held, rows), designDocs(db, held, beside)]);
  const byRow = docsByRow(beside);

  const out: StampedText[] = [];
  // The text is in the stamp by its version, which is as good as the text and shorter.
  const add = (own: RowText, version: number, pieces: Piece[] = []) => {
    const stamp = createHash("sha1").update(JSON.stringify([own, version])).digest("base64url").slice(0, 12);
    out.push({ stamp, text: { ...own, pieces: [...own.pieces, ...pieces] } });
  };
  // The list is depth first, so the rows above one are the last ones seen at each lesser depth.
  const path: TreeRow[] = [];
  const upTo = () => path.map(({ id, title }) => ({ id, title }));
  for (const row of rows) {
    path.length = row.depth;
    const chain = chains.get(row.id);
    const own = {
      row: { id: row.id, title: row.title, status: row.status, onYou: countOnYou(row, chain, Date.now()), updatedAt: row.updatedAt },
      above: upTo(),
      archived: row.archived || path.some((other) => other.archived),
      pieces: rowPieces(row, chain?.steps ?? [], chain?.waits ?? []),
    };
    add(own, row.version, docs.get(row.id));
    path.push(row);
    for (const doc of byRow.get(row.id) ?? []) {
      const about: Piece = { label: "About", text: doc.about, under: "", place: { part: "about", at: 0 } };
      add(
        { row: { id: doc.id, title: doc.title, status: "Doc", onYou: 0, updatedAt: doc.updatedAt }, doc: true, above: upTo(), archived: doc.archived || own.archived, pieces: [about] },
        doc.version,
        designs.get(doc.id),
      );
    }
  }
  return out;
}

/** What brings a copy of the text up to date. `have` is the stamp of each text in that copy. One that is not in the answer is gone. */
export function textUpdates(text: StampedText[], have: Record<string, unknown>): TextUpdate[] {
  return text.map(({ stamp, text: of }) => {
    const id = keyOf(of);
    return { id, stamp, ...(Object.hasOwn(have, id) && have[id] === stamp ? {} : { text: of }) };
  });
}

/** The rows that answer a search, best first. See SearchIndex.search for which those are. */
export async function search(db: Sql, query: Query): Promise<Result[]> {
  const text = await searchText(db);
  const held = heldFor(db);
  const stamps = text.map((each) => each.stamp).join(" ");
  if (held.index?.stamps !== stamps) {
    const made = new SearchIndex();
    for (const each of text) made.add(each.text);
    held.index = { stamps, made };
  }
  return held.index.made.search(query);
}
