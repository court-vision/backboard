import { PARTS, type AskKind } from "./asks";
import { SECTION_ORDER, type SectionName } from "./sections";
import { isSortName, type SortName } from "./sort";

/**
 * How the owner left the screen laid out: how wide the list is, whether it is hidden, which
 * sections he opened or closed, which rows he collapsed, and the order the rows are in. Each is kept
 * in a cookie of his browser, so the server draws the page the way he left it and nothing jumps when
 * it loads. They belong to a browser, not to the project: nothing here is stored with the rows, and
 * a thread never sees them.
 *
 * A cookie can hold anything, so every reader here falls back to the screen's own start.
 */

export const LIST_WIDTH_COOKIE = "bb_list";
export const LIST_HIDDEN_COOKIE = "bb_hide";
export const SECTIONS_COOKIE = "bb_sections";
export const COLLAPSED_COOKIE = "bb_collapsed";
export const SORT_COOKIE = "bb_sort";

/** The list's width in pixels: how narrow and wide the divider lets it go, and where it starts. */
export const LIST_WIDTH = { min: 280, max: 860, start: 540 } as const;
/** The room the open row always keeps beside the list, in pixels. */
export const ROW_MIN = 360;

/**
 * A width the list may have. `room` is how wide the list and the row are together, when that is
 * known: the row keeps ROW_MIN of it, and the list never goes under its least width for that.
 */
export function clampListWidth(width: number, room?: number): number {
  const most = room === undefined ? LIST_WIDTH.max : Math.max(LIST_WIDTH.min, Math.min(LIST_WIDTH.max, room - ROW_MIN));
  if (!Number.isFinite(width)) return Math.min(LIST_WIDTH.start, most);
  return Math.round(Math.max(LIST_WIDTH.min, Math.min(most, width)));
}

export function parseListWidth(value: string | undefined): number {
  return value !== undefined && /^\d{1,5}$/.test(value) ? clampListWidth(Number(value)) : LIST_WIDTH.start;
}

export function parseListHidden(value: string | undefined): boolean {
  return value === "1";
}

export function parseSort(value: string | undefined): SortName {
  return isSortName(value) ? value : "placed";
}

/** What opens and closes in the list: the sections of all rows, and the parts of what is on him. */
export type Fold = SectionName | AskKind;
const FOLDS: Fold[] = [...SECTION_ORDER, ...PARTS];

/** The sections the owner opened (true) or closed (false) himself. A section he never touched is not in it. */
export type SectionChoices = Partial<Record<Fold, boolean>>;

const isFold = (name: string): name is Fold => (FOLDS as string[]).includes(name);

/** The cookie's form is `later-1_done-0`: a section's name, then 1 for open or 0 for closed. */
export function parseSections(value: string | undefined): SectionChoices {
  const choices: SectionChoices = {};
  for (const part of (value ?? "").split("_")) {
    const match = /^([a-z]+)-([01])$/.exec(part);
    if (match && isFold(match[1])) choices[match[1]] = match[2] === "1";
  }
  return choices;
}

export function sectionsValue(choices: SectionChoices): string {
  return FOLDS.flatMap((name) => (choices[name] === undefined ? [] : [`${name}-${choices[name] ? 1 : 0}`])).join("_");
}

/**
 * Whether a section of the list is drawn open. The section that holds the open row is, so the row
 * he is reading is never out of sight in the list. Otherwise it is as he left it, and a section he
 * never touched starts as the screen has it: Later and Done closed, everything else open.
 */
export function sectionOpen(name: Fold, choices: SectionChoices, holdsOpenRow: boolean): boolean {
  return holdsOpenRow || (choices[name] ?? (name !== "later" && name !== "done"));
}

/** The longest the list of collapsed rows gets, in characters. A browser drops a cookie of more than 4,096 bytes whole. */
export const COLLAPSED_MAX = 3500;

/** The ids of the rows he collapsed, the last one he did at the end. An id never has a "_" in it. */
export function parseCollapsed(value: string | undefined): ReadonlySet<string> {
  return new Set((value ?? "").split("_").filter((id) => /^[a-z0-9][a-z0-9-]*$/.test(id)));
}

/** The cookie's form is the ids with a "_" between them. When they do not all fit, the ones he collapsed first are let go. */
export function collapsedValue(ids: Iterable<string>): string {
  const kept = [...ids];
  while (kept.join("_").length > COLLAPSED_MAX) kept.shift();
  return kept.join("_");
}
