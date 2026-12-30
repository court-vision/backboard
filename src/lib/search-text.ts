import { createHash } from "node:crypto";

import { readAsk } from "./asks";
import { prName, readChains, type Step } from "./chain";
import { HELD } from "./chain-status";
import type { Sql } from "./db";
import { docBlocks, splitDoc, TASK } from "./doc";
import { countOnYou } from "./on-you";
import { SearchIndex, SECTION, type Piece, type Place, type Query, type Result, type RowText } from "./search";
import { docBodies, listRows, type TreeRow } from "./store";
import type { Wait } from "./waits";

/**
 * The text a search looks in, read from the database: everything a row says. That is its title, what
 * it waits on, the newest version of its doc with its plan, and the pull requests and waits of its
 * merge chain.
 *
 * The rows are read each time it is asked for, so it is never older than they are. The docs are most
 * of it, and a stored version of a doc never changes, so each is read and taken apart once.
 */

/** One row's text, and a stamp that is another one whenever the text is. */
export type StampedText = { stamp: string; text: RowText };

/** What a screen is sent for a row: the stamp, and the text only when the screen does not have that one. */
export type TextUpdate = { id: string; stamp: string; text?: RowText };
/** What brings a screen's copy up to date (api/text), and where the telling of changes stood when it was read (lib/live). */
export type TextAnswer = { mark: string; rows: TextUpdate[] };

type Held = {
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

/** The text of every row in the order of the list, archived rows too. */
export async function searchText(db: Sql): Promise<StampedText[]> {
  const held = heldFor(db).docs;
  const [rows, chains] = await Promise.all([listRows(db, { includeArchived: true }), readChains(db)]);
  // The docs of the rows as they were read here. They are not looked up in what is held once the
  // missing ones have arrived: another reading may have put a newer or an older version there.
  const docs = new Map<string, Piece[]>();
  const missing: { rowId: string; version: number }[] = [];
  for (const { id, version } of rows) {
    const doc = held.get(id);
    if (doc?.version === version) docs.set(id, doc.pieces);
    else missing.push({ rowId: id, version });
  }
  for (const { rowId, version, body } of await docBodies(db, missing)) {
    const pieces = docPieces(body);
    docs.set(rowId, pieces);
    held.set(rowId, { version, pieces });
  }

  const out: StampedText[] = [];
  // The list is depth first, so the rows above one are the last ones seen at each lesser depth.
  const path: TreeRow[] = [];
  for (const row of rows) {
    path.length = row.depth;
    const chain = chains.get(row.id);
    const own = {
      row: { id: row.id, title: row.title, status: row.status, onYou: countOnYou(row, chain, Date.now()), updatedAt: row.updatedAt },
      above: path.map(({ id, title }) => ({ id, title })),
      archived: row.archived || path.some((other) => other.archived),
      pieces: rowPieces(row, chain?.steps ?? [], chain?.waits ?? []),
    };
    // The doc is in the stamp by its version, which is as good as its text and shorter.
    const stamp = createHash("sha1").update(JSON.stringify([own, row.version])).digest("base64url").slice(0, 12);
    out.push({ stamp, text: { ...own, pieces: [...own.pieces, ...(docs.get(row.id) ?? [])] } });
    path.push(row);
  }
  return out;
}

/** What brings a copy of the text up to date. `have` is the stamp of each row's text in that copy. A row that is not in the answer is gone. */
export function textUpdates(text: StampedText[], have: Record<string, unknown>): TextUpdate[] {
  return text.map(({ stamp, text: of }) => ({ id: of.row.id, stamp, ...(Object.hasOwn(have, of.row.id) && have[of.row.id] === stamp ? {} : { text: of }) }));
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
