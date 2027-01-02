import { MAX_QUERY } from "./view";

/**
 * Finding rows by the words in them. The screen searches here, in the browser, over a copy of the
 * text (lib/text-copy), and the connector's search call searches here, on the server, over the same
 * text (lib/search-text). So the owner and a thread find the same rows in the same order, and
 * nothing in this file may need a server or a page.
 *
 * It reads words and not meaning: a row is found by what is written in it. A search takes about a
 * millisecond, because the text is looked through once, when it is added, and each search only looks
 * at the places its words are in.
 */

/** One word or quoted phrase of a search. */
export type Term = {
  /** As it was typed. */
  words: string;
  /** Finds it from the start of a word to that word's end, so "merg" finds "merged". Global: for matchAll, search and replace. */
  find: RegExp;
  /** Finds it only as it was typed, as whole words. */
  exact: RegExp;
  /** Every place that has the term has a word that starts with this: its longest run of letters and digits, in lower case. */
  key: string;
  /** Whether the reverse is true as well, so that the index alone says where the term is. Not for a phrase, a name such as backend#226, or a number. */
  plain: boolean;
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
  part: "waiting" | "step" | "wait" | "plan" | "doc" | "about";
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

/** One piece of a row's text: a paragraph, a list item, a table row, a step of its plan. */
export type Piece = Passage & {
  /** What the search looks in besides the text, where the row holds more than it shows, such as where a link goes. */
  source?: string;
  /** The heading it is under. Words there count for it, because the reader sees it beside the piece. */
  under: string;
};

/** What a search shows of a row. */
export type FoundRow = {
  id: string;
  title: string;
  status: string;
  /** How many things are on the owner. */
  onYou: number;
  updatedAt: string;
};

/** Everything one row says, or one of the design docs beside it, ready to be searched. */
export type RowText = {
  row: FoundRow;
  /** It is a design doc, and the last of the rows above it is the one it belongs to. */
  doc?: true;
  /** The rows above it, top first. */
  above: { id: string; title: string }[];
  /** Off the list, itself or with a row above it. */
  archived: boolean;
  /** Everything it says besides its title, in the order the screen shows it. */
  pieces: Piece[];
};

export type Result = Omit<RowText, "pieces"> & {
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
const WORDS = new RegExp(`${LETTER}+`, "gu");
/** The words of a text, in lower case. */
const wordsOf = (text: string): string[] => text.toLowerCase().match(WORDS) ?? [];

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
  const runs = wordsOf(looked);
  return {
    words,
    key: runs.reduce((longest, run) => (run.length > longest.length ? run : longest), ""),
    plain: [looked, words].every((each) => wordsOf(each)[0] === each.toLowerCase()) && !/\d$/.test(looked),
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
export const SECTION = "Section";

/** A piece that has words of the search, with which of them, as bits. */
type Hit = { piece: Piece; own: number; exact: number };

type Scored = Omit<Result, "missing"> & {
  /** Every term the row has, wherever it is. */
  has: number;
  /** The most terms that stand together in one place of it. */
  together: number;
  /** What the order goes by, the first difference deciding. Larger is better. */
  rank: number[];
};

/** `title` is what the row's title and id have, `hit` the pieces that have something, and `under` says which terms a heading has. */
function score({ row, doc, above, archived }: RowText, title: Omit<Hit, "piece">, hit: Hit[], under: (heading: string) => number, { terms, together: phrase }: Query): Scored {
  const every = (1 << terms.length) - 1;
  const beside = (text: string, own: number) => (phrase && own === every && text.search(phrase) !== -1 ? 1 : 0);
  let has = title.own;
  let exact = title.exact;
  const found = hit.map(({ piece, own, exact: typed }) => {
    has |= own;
    exact |= typed;
    // What the reader sees with a piece counts for it: the row's title, and the heading it is under.
    return { piece, own, exact: count(typed), together: count(own | title.own | under(piece.under)), beside: beside(piece.text, own) };
  });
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
  const together = best ? best.together : count(title.own);
  return {
    row,
    ...(doc && { doc }),
    above,
    archived,
    has,
    together,
    passages: shown.map(({ piece: { label, text, source, place } }) => ({
      label,
      // The words may be only in what the screen leaves out. Then the passage is shown as it was written.
      text: source !== undefined && hits([text], terms) === 0 ? source : text,
      place,
    })),
    rank: [
      together,
      Math.max(count(title.own), best ? count(best.own) : 0),
      Math.max(beside(row.title, title.own), best ? best.beside : 0),
      count(title.own),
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
 * The text of the rows, and for each word in it the pieces it is in. Rows are added in the order of
 * the list, which is the order rows that answer a search equally well are found in.
 */
export class SearchIndex {
  /** Every piece of every row, and before each row's own pieces one for its title and id, which has no `piece`. */
  private readonly places: { of: RowText; piece?: Piece }[] = [];
  /** The places each word is in, by their number, in order. */
  private readonly at = new Map<string, number[]>();
  /** The words in alphabetical order, so those with the same start are side by side. Made at the first search after a row was added. */
  private words: string[] | null = null;

  add(of: RowText): void {
    this.words = null;
    this.place({ of }, [of.row.title, of.row.id]);
    for (const piece of of.pieces) this.place({ of, piece }, [piece.text, piece.source ?? ""]);
  }

  private place(place: { of: RowText; piece?: Piece }, texts: string[]): void {
    const number = this.places.push(place) - 1;
    for (const word of texts.flatMap(wordsOf)) {
      const at = this.at.get(word);
      if (!at) this.at.set(word, [number]);
      else if (at[at.length - 1] !== number) at.push(number);
    }
  }

  private startingWith(start: string): string[] {
    const words = (this.words ??= [...this.at.keys()].sort());
    let from = 0;
    for (let to = words.length; from < to; ) {
      const middle = (from + to) >> 1;
      if (words[middle] < start) from = middle + 1;
      else to = middle;
    }
    let end = from;
    while (end < words.length && words[end].startsWith(start)) end += 1;
    return words.slice(from, end);
  }

  /** The places that have a term of the search, by their number, each with which terms it has. */
  private find(terms: Term[]): Map<number, Omit<Hit, "piece">> {
    const found = new Map<number, Omit<Hit, "piece">>();
    const note = (number: number, own: number, exact: number) => {
      const hit = found.get(number);
      if (!hit) found.set(number, { own, exact });
      else {
        hit.own |= own;
        hit.exact |= exact;
      }
    };
    terms.forEach((term, index) => {
      const bit = 1 << index;
      const words = this.startingWith(term.key);
      if (term.plain) {
        const typed = term.words.toLowerCase();
        for (const word of words) for (const number of this.at.get(word)!) note(number, bit, word === typed ? bit : 0);
        return;
      }
      // The index only says where the term may be. What is written there settles it.
      for (const number of new Set(words.flatMap((word) => this.at.get(word)!))) {
        const { of, piece } = this.places[number];
        const texts = piece ? [piece.text, piece.source ?? ""] : [of.row.title, of.row.id];
        if (hits(texts, [term])) note(number, bit, hits(texts, [term], "exact") ? bit : 0);
      }
    });
    return found;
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
  search(query: Query): Result[] {
    const { terms } = query;
    const byRow = new Map<RowText, { title: Omit<Hit, "piece">; hit: Hit[] }>();
    for (const [number, bits] of [...this.find(terms)].sort(([a], [b]) => a - b)) {
      const { of, piece } = this.places[number];
      const row = byRow.get(of) ?? { title: { own: 0, exact: 0 }, hit: [] };
      if (piece) row.hit.push({ piece, ...bits });
      else row.title = bits;
      byRow.set(of, row);
    }
    // Many pieces are under the same heading, so each heading is looked in once.
    const headings = new Map<string, number>();
    const under = (heading: string) => {
      if (!headings.has(heading)) headings.set(heading, hits([heading], terms));
      return headings.get(heading)!;
    };
    const scored = [...byRow].map(([of, { title, hit }]) => score(of, title, hit, under, query));
    const most = scored.reduce((max, each) => Math.max(max, count(each.has)), 0);
    const together = scored.reduce((max, each) => Math.max(max, each.together), 0);
    return scored
      .filter((each) => count(each.has) === most || (together > 1 && each.together === together))
      .sort(byRank)
      .map(({ row, doc, above, archived, passages, has }) => ({
        row,
        ...(doc && { doc }),
        above,
        archived,
        passages,
        missing: terms.filter((_, index) => (has & (1 << index)) === 0).map((each) => each.words),
      }));
  }
}

/** How many rows and docs a search found, in words: "3 rows and 1 doc". */
export function countFound(results: Result[]): string {
  const docs = results.filter((result) => result.doc).length;
  const rows = results.length - docs;
  const said = [rows > 0 && `${rows} ${rows === 1 ? "row" : "rows"}`, docs > 0 && `${docs} ${docs === 1 ? "doc" : "docs"}`];
  return said.filter(Boolean).join(" and ");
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
