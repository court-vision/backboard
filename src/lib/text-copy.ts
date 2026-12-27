import { SearchIndex, type RowText } from "./search";
import type { TextAnswer } from "./search-text";

/**
 * This tab's copy of what every row says, and the index it searches in on each key. Without the copy
 * each key would wait for the server.
 *
 * The server says when a row was written (components/live), and then only the rows that changed are
 * asked for. The copy belongs to the tab and not to a page, because every click on a row draws the
 * whole page again.
 */

let rows = new Map<string, { stamp: string; text: RowText }>();
let index: SearchIndex | null = null;
/** Where the server's telling stood when this copy was read there. */
let mark: string | null = null;
let asking = false;
/** The newest mark heard. */
let heard: string | null = null;
/** This copy may be behind whatever the marks say: see lookAgain. */
let behind = false;
const watchers = new Set<() => void>();

/** How long the index is worked on at a time, in milliseconds. Between two turns the page answers him. */
const TURN_MS = 8;

/** The index of the newest text this tab has, or null while it has none. */
export const currentIndex = (): SearchIndex | null => index;

export function watchIndex(tell: () => void): () => void {
  watchers.add(tell);
  return () => watchers.delete(tell);
}

async function indexOf(texts: RowText[]): Promise<SearchIndex> {
  const made = new SearchIndex();
  let from = performance.now();
  for (const text of texts) {
    made.add(text);
    if (performance.now() - from < TURN_MS) continue;
    await new Promise((resolve) => setTimeout(resolve));
    from = performance.now();
  }
  return made;
}

async function readNewer(): Promise<void> {
  const have = Object.fromEntries([...rows].map(([id, { stamp }]) => [id, stamp]));
  const response = await fetch("/api/text", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ have }) });
  if (!response.ok) throw new Error(`The text could not be read (${response.status}).`);
  const answer = (await response.json()) as TextAnswer;
  // The answer has every row there is, in the order of the list. One that came without its text is as this copy has it.
  const next = new Map(answer.rows.map(({ id, stamp, text }) => [id, { stamp, text: text ?? rows.get(id)!.text }]));
  index = await indexOf([...next.values()].map(({ text }) => text));
  rows = next;
  mark = answer.mark;
  for (const tell of watchers) tell();
}

/**
 * Brings the copy up to `newest`, where the server's telling stands now. It asks once at a time, and
 * again if more was told meanwhile. When it cannot be read, the tab keeps the copy it has, or the
 * search stays with the server, until the next time the server tells of a change.
 */
export async function catchUp(newest: string): Promise<void> {
  heard = newest;
  if (asking) return;
  asking = true;
  try {
    while (behind || heard !== mark) {
      const reading: string | null = heard;
      behind = false;
      await readNewer();
      // The answer may be newer than what was heard. Then nothing more was told, and this is the newest.
      if (!behind && heard === reading) break;
    }
  } catch {
    // Nothing to do until the next time: see above.
    behind = true;
  } finally {
    asking = false;
  }
}

/**
 * Asks for what is new although the server told of nothing: a time has come that a merge chain
 * waited for, which changes how much is on him and is written nowhere. An answer that is on its way
 * may be from before that time, so then it is asked once more after it.
 */
export async function lookAgain(): Promise<void> {
  if (heard === null) return; // The first word brings the first copy.
  behind = true;
  await catchUp(heard);
}
