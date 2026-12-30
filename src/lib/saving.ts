/**
 * What the owner has ticked and written on his steps and not saved yet. It lives in his browser tab
 * (components/saving.tsx) until he presses Save, which sends it to /api/save.
 */

/** One of his steps as he left it on the screen. */
export type Edit = {
  /** Whether it was ticked before he touched it. Null when a Save got no answer, so that nobody knows. */
  was: boolean | null;
  done: boolean;
  note: string;
  /** What stood under the step when he last changed something on it. */
  seen: string;
};

/** By the row's id, then by the step's key (see plan.ts). A step he has not changed is not in it. */
export type Edits = Record<string, Record<string, Edit>>;

export type SaveAsked = { zone: string; rows: { row: string; steps: { key: string; done: boolean; note: string; seen: string }[] }[] };

/** What came of a Save. All that is in none of these was saved. */
export type SaveAnswer = {
  /** Changes to steps that a thread had changed or taken out by then. Nothing was done with them. */
  missed: { row: string; title: string; key: string; note: string }[];
  /** The titles of the rows that are done now, because nothing was left on them. */
  finished: string[];
  /** The rows that could not be saved. */
  failed: { row: string; why: string | null }[];
};

export const MAX_NOTE = 4_000;
/** The most rows in one Save, and the most steps of one row. */
export const MAX_STEPS_SAVED = 200;

const isEmpty = (group: object) => Object.keys(group).length === 0;

/** The edits with one step as it is now. A step that is as it was before he touched it is no edit. */
export function withEdit(edits: Edits, row: string, key: string, edit: Edit): Edits {
  const steps = { ...edits[row], [key]: edit };
  if (edit.done === edit.was && edit.note.trim() === "") delete steps[key];
  const next = { ...edits, [row]: steps };
  if (isEmpty(steps)) delete next[row];
  return next;
}

/** What is still to be saved once `sent` was, but for the rows that failed: what he went on to change meanwhile. */
export function without(edits: Edits, sent: Edits, failed: string[]): Edits {
  let left = edits;
  for (const [row, steps] of Object.entries(sent)) {
    if (failed.includes(row)) continue;
    for (const [key, edit] of Object.entries(steps)) {
      // A step that is not in the edits any more is as it was before he touched it.
      const now = left[row]?.[key] ?? { done: edit.was ?? edit.done, note: "", seen: edit.seen };
      left = withEdit(left, row, key, now === edit ? { ...edit, was: edit.done, note: "" } : { ...now, was: edit.done });
    }
  }
  return left;
}

/**
 * What is still to be saved when it is not known whether `sent` was. Each of its steps may be ticked
 * either way by now, so what he makes of it is to be saved whatever it is, also if he puts it back.
 */
export function maybeSaved(edits: Edits, sent: Edits): Edits {
  let left = edits;
  for (const [row, steps] of Object.entries(sent)) {
    for (const [key, edit] of Object.entries(steps)) {
      const now = left[row]?.[key] ?? { done: edit.was ?? edit.done, note: "", seen: edit.seen };
      left = withEdit(left, row, key, { ...now, was: null });
    }
  }
  return left;
}

export const countEdits = (edits: Edits): number => Object.values(edits).reduce((sum, steps) => sum + Object.keys(steps).length, 0);

export const asked = (edits: Edits, zone: string): SaveAsked => ({
  zone,
  rows: Object.entries(edits).map(([row, steps]) => ({ row, steps: Object.entries(steps).map(([key, { done, note, seen }]) => ({ key, done, note, seen })) })),
});

/** A step's words, from its key. */
export const wordsOf = (key: string): string => key.replace(/^\d+(\/\d+)? /, "");
