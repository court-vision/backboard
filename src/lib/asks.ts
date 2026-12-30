/**
 * What a step of a plan asks of the owner. A thread says it with the word the
 * step starts with, and the one list of what is on the owner (on-you.ts) has a
 * part for each:
 *
 *   Press:   only the owner can do it, and work waits for it
 *   Decide:  a question that needs his answer
 *   Try:     something to look at or try, or an optional chore; no work waits for it
 *
 * A step that starts with none of them is the thread's own. Nothing is guessed
 * from the rest of its words.
 */

export type AskKind = "press" | "decide" | "try";

/** The parts of the list, in the order the screen shows them. */
export const PARTS: AskKind[] = ["press", "decide", "try"];
export const PART_TITLE: Record<AskKind, string> = { press: "Press now", decide: "Decide", try: "Try when you like" };

// The word may be in bold: "**Press:** the button".
const WORD = /^(\*\*|__)?(press|decide|try)(?::\1|\1:)\s+(?=\S)/i;

export type Ask = { kind: AskKind | null; /** The step without the word. */ words: string };

export function readAsk(text: string): Ask {
  const word = WORD.exec(text);
  return word ? { kind: word[2].toLowerCase() as AskKind, words: text.slice(word[0].length) } : { kind: null, words: text };
}
