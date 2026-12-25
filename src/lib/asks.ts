/**
 * What a line on the owner asks for. A thread says it with the word the line
 * starts with, and the one list of what is on the owner (on-you.ts) has a part
 * for each:
 *
 *   Press:   only the owner can do it, and work waits for it
 *   Decide:  a question that needs his answer
 *   Try:     something to look at or try, or an optional chore; no work waits for it
 *
 * A line that starts with none of them is kept and shown all the same, in a
 * part of its own. Nothing is guessed from the rest of a line.
 */

export type AskKind = "press" | "decide" | "try";

/** The parts of the list, in the order the screen shows them. */
export const PARTS = ["press", "decide", "try", "unsorted"] as const;
export type Part = (typeof PARTS)[number];
export const PART_TITLE: Record<Part, string> = { press: "Press now", decide: "Decide", try: "Try when you like", unsorted: "Not sorted" };

/**
 * A started merge chain puts its own lines in a row's on_you (see chain.ts). They start with this,
 * so that a thread sending the whole list can neither drop them nor write one itself.
 */
export const CHAIN_ON_YOU_PREFIX = "Merge chain: ";

const WORD = /^(press|decide|try):\s+(?=\S)/i;

export type Ask = { kind: AskKind | null; /** The line without the word. */ words: string };

export function readAsk(line: string): Ask {
  // A chain says this when it has stopped, and it goes on once the owner has acted.
  if (line.startsWith(CHAIN_ON_YOU_PREFIX)) return { kind: "press", words: line };
  const word = WORD.exec(line);
  return word ? { kind: word[1].toLowerCase() as AskKind, words: line.slice(word[0].length) } : { kind: null, words: line };
}

/**
 * A key for each of a row's lines on the screen that goes with the line and not with its place. The
 * box he has the keyboard on is then not another line's box after the one above it is gone. A line
 * that is there twice has two keys.
 */
export const lineKey = (lines: string[], at: number): string => `${lines.slice(0, at).filter((line) => line === lines[at]).length} ${lines[at]}`;
