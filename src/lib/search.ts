import { allSteps, prName, type Step } from "./chain";
import type { Sql } from "./db";
import { docBlocks, splitDoc } from "./doc";
import { latestDocs, listRows, type Doc, type TreeRow } from "./store";
import { MAX_QUERY } from "./view";

/**
 * Finding rows by the words in them. The screen's search box and the connector's search call both
 * go through here, so the owner and a thread find the same rows in the same order.
 *
 * It looks in everything a row says: its title, what it waits on, what is on the owner (the lines
 * he ticked off too), the newest version of its doc, and the pull requests of its merge chain. It
 * reads words and not meaning: a row is found by what is written in it.
 *
 * Every search reads all rows and their docs and looks through them here. That is the simplest
 * thing that can find part of a name (`backend#226`, `OPS_ALERT_USER_IDS`) as well as a word, and a
 * project's rows are small enough for it.
 */

/** One word or quoted phrase of a search. */
export type Term = {
  /** As it was typed. */
  words: string;
  /** Finds it from the start of a word to that word's end, so "merg" finds "merged". Global: for matchAll, search and replace. */
  find: RegExp;
  /** Finds it only as it was typed, as whole words. */
  exact: RegExp;
};

export type Query = {
  /** The search as it was typed, on one line. */
  text: string;
  terms: Term[];
  /** Finds all the terms side by side, in the order they were typed. null for a search of one term. */
  together: RegExp | null;
};

/** Where in a row something is written. The screen puts an id on that place, so a result opens the row right there. */
export type Place = {
  part: "waiting" | "on-you" | "ticked" | "step" | "plan" | "chain" | "doc";
  /** In a part of the doc, the line it starts on, counted from 1. In a list, its place there, counted from 0. */
  at: number;
};

/** One piece of a row that has words of the search in it. */
export type Passage = {
  /** What it is, in the screen's words: "On you", "Plan, done", the heading it is under in the doc, or "Section" for a heading itself. */
  label: string;
  text: string;
  place: Place;
};

export type Result = {
  row: TreeRow;
  /** The rows above it, top first. */
  above: TreeRow[];
  /** Off the list, itself or with a row above it. */
  archived: boolean;
  /** The pieces that answer the search best, best first. Empty when only the title does. */
  passages: Passage[];
  /** The words of the search the row does not have, as they were typed. */
  missing: string[];
};

const MAX_TERMS = 12;
/** How many pieces of one row a result shows. */
const MAX_PASSAGES = 3;

// Words that say nothing about what a search is after. They are left out of it, unless it has no other.
const COMMON = new Set(
  "a about an and any are as at be been but by can could did do does for from had has have he how i if in into is it its me my of on or our should so some than that the their then there these they this to us was we were what when where which who why will with would you".split(
    " ",
  ),
);

const LETTER = "[\\p{L}\\p{N}]";

/**
 * A word without its ending, so that "pricing" also finds "price" and "queries" finds "query". It is
 * rough on purpose: at least four letters stay, only whole words of letters are touched, and what
 * it finds by mistake is ranked under the rows that have the word as it was typed.
 */
function stem(word: string): string {
  const base = word.replace(/['’]s$/i, "");
  if (!/^\p{L}+$/u.test(base) || /ss$/i.test(base)) return base;
  const cut = ["ings", "ing", "ied", "ies", "ed", "es", "s", "e", "y"].find(
    (ending) => base.toLowerCase().endsWith(ending) && base.length - ending.length >= 4,
  );
  return cut ? base.slice(0, -cut.length) : base;
}

/** A word or phrase as the inside of a pattern. A space, a hyphen and an underscore count as the same, and so do the two apostrophes. */
function pattern(words: string): string {
  return words
    .replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")
    .replace(/[-_\s]+/g, "[-_\\s]+")
    .replace(/['’]/g, "['’]");
}

function term(words: string, phrase: boolean): Term {
  const looked = phrase ? words : stem(words);
  const start = new RegExp(`^${LETTER}`, "u").test(words) ? `(?<!${LETTER})` : "";
  const wordEnd = new RegExp(`${LETTER}$`, "u");
  // A number is never the start of a longer number: #24 does not find #244.
  const rest = wordEnd.test(looked) ? `${/\d$/.test(looked) ? "(?!\\d)" : ""}${LETTER}*` : "";
  return {
    words,
    find: new RegExp(`${start}${pattern(looked)}${rest}`, "giu"),
    exact: new RegExp(`${start}${pattern(words)}${wordEnd.test(words) ? `(?!${LETTER})` : ""}`, "iu"),
  };
}

/**
 * A search as it was typed, taken apart: every word on its own, and what stands in quotes as one
 * phrase. null when there is nothing in it to look for yet (it is empty, or one letter).
 */
export function parseQuery(input: string): Query | null {
  const text = input.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, MAX_QUERY).trim();
  const words: { text: string; phrase: boolean }[] = [];
  for (const [, quoted, bare] of text.replace(/[“”„]/g, '"').matchAll(/"([^"]*)"|([^\s"]+)/g)) {
    const phrase = quoted !== undefined;
    // The marks a sentence puts around a word are not part of it. A # or a dot in front may be: #226, .env.
    const word = phrase ? quoted.trim() : bare.replace(/^[('‘,;:!?]+|[)'’,;:!?.]+$/g, "");
    if (/[\p{L}\p{N}]/u.test(word)) words.push({ text: word, phrase });
  }
  const telling = words.filter((word) => word.phrase || !COMMON.has(word.text.toLowerCase()));
  const kept = telling.length ? telling : words;
  if (kept.reduce((sum, word) => sum + word.text.length, 0) < 2) return null;
  const terms = new Map<string, Term>();
  for (const word of kept) {
    const made = term(word.text, word.phrase);
    const same = made.find.source.toLowerCase();
    if (!terms.has(same)) terms.set(same, made);
  }
  const looked = [...terms.values()].slice(0, MAX_TERMS);
  const together = looked.length > 1 ? new RegExp(looked.map((each) => each.find.source).join("[^\\p{L}\\p{N}]+"), "iu") : null;
  return { text, terms: looked, together };
}

/**
 * Which terms are in any of the texts, as bits: the first term is 1, the second 2, the third 4. Each
 * text is looked in by itself, so that a phrase is never found across the end of one and the start
 * of the next.
 */
function hits(texts: string[], terms: Term[], how: "find" | "exact" = "find"): number {
  return terms.reduce((bits, each, index) => (texts.some((text) => text.search(each[how]) !== -1) ? bits | (1 << index) : bits), 0);
}

function count(bits: number): number {
  let ones = 0;
  for (let left = bits; left; left &= left - 1) ones += 1;
  return ones;
}

/** The label of a passage that is a heading of the doc. */
const SECTION = "Section";

type Piece = Passage & {
  /** What the search looks in. More than the text where the row holds more than it shows, such as where a link goes. */
  source: string;
  /** The heading it is under. Words there count for it, because the reader sees it beside the piece. */
  under: string;
};

/** Everything a row says besides its title, in the order the screen shows it. */
function pieces(row: TreeRow, doc: Doc | undefined, steps: Step[]): Piece[] {
  const plain = (part: Place["part"], label: string, texts: string[]): Piece[] =>
    texts.map((text, at) => ({ label, text, source: text, under: "", place: { part, at } }));
  const out = [
    ...plain("waiting", "Waiting on", row.waitingOn ? [row.waitingOn] : []),
    ...plain("on-you", "On you", row.onYou),
    ...plain("ticked", "Ticked off", row.ticked.map((entry) => entry.line)),
    ...plain("step", "Pull request", steps.map((step) => [prName(step), step.title, step.summary].filter(Boolean).join(" · "))),
  ];
  const parts = doc ? splitDoc(doc.body) : null;
  for (const [part, heading] of [["chain", "PR chain"], ["plan", "Plan"], ["doc", null]] as const) {
    const text = part === "doc" ? parts?.rest : parts?.[part];
    for (const block of text ? docBlocks(text) : []) {
      const section = heading ?? block.section;
      const state = block.ticked === null ? "" : block.ticked ? ", done" : ", not done";
      out.push({
        label: block.heading ? SECTION : `${section ?? "Doc"}${state}`,
        text: block.text,
        source: block.source,
        under: section ?? "",
        place: { part, at: block.line },
      });
    }
  }
  return out;
}

type Scored = Omit<Result, "missing"> & {
  /** Every term the row has, wherever it is. */
  has: number;
  /** The most terms that stand together in one place of it. */
  together: number;
  /** What the order goes by, the first difference deciding. Larger is better. */
  rank: number[];
};

function score(row: TreeRow, all: Piece[], { terms, together: phrase }: Query): Omit<Scored, "above" | "archived"> | null {
  const named = [row.title, row.id];
  const title = hits(named, terms);
  let has = title;
  let exact = hits(named, terms, "exact");
  const beside = (text: string) => (phrase && text.search(phrase) !== -1 ? 1 : 0);
  const found: { piece: Piece; own: number; exact: number; together: number; beside: number }[] = [];
  for (const piece of all) {
    const texts = piece.source === piece.text ? [piece.text] : [piece.text, piece.source];
    const own = hits(texts, terms);
    if (own === 0) continue;
    const typed = hits(texts, terms, "exact");
    has |= own;
    exact |= typed;
    // What the reader sees with a piece counts for it: the row's title, and the heading it is under.
    found.push({ piece, own, exact: count(typed), together: count(own | title | hits([piece.under], terms)), beside: beside(piece.text) });
  }
  if (has === 0) return null;
  const isHeading = ({ piece }: (typeof found)[number]) => (piece.label === SECTION ? 1 : 0);
  // Equals keep their order, which is the order the screen shows the pieces in. A heading goes after what is under it.
  found.sort(
    (a, b) => b.together - a.together || count(b.own) - count(a.own) || b.beside - a.beside || b.exact - a.exact || isHeading(a) - isHeading(b),
  );

  const best = found[0];
  const shown: typeof found = [];
  let covered = 0;
  for (const each of found) {
    if (shown.length === MAX_PASSAGES) break;
    // After the first, a piece is worth showing when it is as good as that one, or has a word no piece shown has.
    if (shown.length && count(each.own) < count(best.own) && (each.own & ~covered) === 0) continue;
    // A heading says nothing more once a piece under it is shown, because that one names it.
    if (isHeading(each) && shown.some((other) => other.piece.under === each.piece.text)) continue;
    shown.push(each);
    covered |= each.own;
  }
  const together = best ? best.together : count(title);
  return {
    row,
    has,
    together,
    passages: shown.map(({ piece: { label, text, source, place } }) => ({
      label,
      // The words may be only in what the screen leaves out. Then the passage is shown as it was written.
      text: hits([text], terms) === 0 ? source : text,
      place,
    })),
    rank: [
      together,
      Math.max(count(title), best ? count(best.own) : 0),
      Math.max(beside(row.title), best ? best.beside : 0),
      count(title),
      count(exact),
      best ? found.filter((each) => each.together === best.together).length : 0,
      Date.parse(row.updatedAt),
    ],
  };
}

function byRank(a: Scored, b: Scored): number {
  if (a.archived !== b.archived) return a.archived ? 1 : -1;
  const at = a.rank.findIndex((value, index) => value !== b.rank[index]);
  return at === -1 ? 0 : b.rank[at] - a.rank[at];
}

/**
 * The rows that answer a search, best first: those with the most words in one place, and of those
 * the ones that have them side by side, then the ones that have them in the title. Archived rows
 * come last.
 *
 * A row answers when it has every word, or when it has several together and no row has more. The
 * second is for a search of many words, where the right row says it in one line but lacks a word
 * that some long doc happens to have. When no row has every word, those with the most stand in.
 */
export async function search(db: Sql, query: Query): Promise<Result[]> {
  const [rows, docs, steps] = await Promise.all([listRows(db, { includeArchived: true }), latestDocs(db), allSteps(db)]);
  const { terms } = query;
  const scored: Scored[] = [];
  // The list is depth first, so the rows above one are the last ones seen at each lesser depth.
  const path: TreeRow[] = [];
  for (const row of rows) {
    path.length = row.depth;
    const result = score(row, pieces(row, docs.get(row.id), steps.get(row.id) ?? []), query);
    if (result) scored.push({ ...result, above: [...path], archived: row.archived || path.some((other) => other.archived) });
    path.push(row);
  }
  const most = Math.max(0, ...scored.map((each) => count(each.has)));
  const together = Math.max(0, ...scored.map((each) => each.together));
  return scored
    .filter((each) => count(each.has) === most || (together > 1 && each.together === together))
    .sort(byRank)
    .map(({ row, above, archived, passages, has }) => ({
      row,
      above,
      archived,
      passages,
      missing: terms.filter((_, index) => (has & (1 << index)) === 0).map((each) => each.words),
    }));
}

/** A stretch of a text, and whether it is one of the words of the search. */
export type Stretch = { text: string; hit: boolean };

/** Every place in a text where a term is, as [start, end], with which term it is. */
function spots(text: string, terms: Term[]): { start: number; end: number; term: number }[] {
  return terms
    .flatMap(({ find }, term) => [...text.matchAll(find)].map((match) => ({ start: match.index, end: match.index + match[0].length, term })))
    .sort((a, b) => a.start - b.start || b.end - a.end);
}

/** A text cut where the words of the search start and end, for the screen to mark them. */
export function stretches(text: string, terms: Term[]): Stretch[] {
  const out: Stretch[] = [];
  let at = 0;
  for (const { start, end } of spots(text, terms)) {
    if (start < at) continue; // Two terms found the same word.
    if (start > at) out.push({ text: text.slice(at, start), hit: false });
    out.push({ text: text.slice(start, end), hit: true });
    at = end;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

/** At most about `max` characters of a text, around the place with the most words of the search in it. */
export function excerpt(text: string, terms: Term[], max: number): string {
  if (text.length <= max) return text;
  const lead = Math.round(max / 5);
  const all = spots(text, terms);
  let from = 0;
  let most = 0;
  // A passage can be a whole code block with a word in it thousands of times, so each look stops at
  // the end of its window, and the first window with every word in it is the last one looked at.
  for (let first = 0; first < all.length && most < terms.length; first += 1) {
    const begin = Math.max(0, all[first].start - lead);
    const seen = new Set<number>();
    for (let at = first; at < all.length && all[at].start < begin + max; at += 1) {
      if (all[at].end <= begin + max) seen.add(all[at].term);
    }
    if (seen.size > most) {
      most = seen.size;
      from = begin;
    }
  }
  // Near the end of the text, take the last stretch whole.
  from = Math.min(from, text.length - max);
  let to = from + max;
  if (from > 0) from = text.indexOf(" ", from) + 1 || from;
  if (to < text.length) to = Math.max(text.lastIndexOf(" ", to), from + 1);
  return `${from > 0 ? "… " : ""}${text.slice(from, to).trim()}${to < text.length ? " …" : ""}`;
}
