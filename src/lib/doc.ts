import { docOf } from "./front-matter";

/**
 * A row's file opens with its fields (front-matter.ts). Under them is the doc, which is free text
 * that a thread writes however the work needs. One part of it has a fixed shape so the screen can
 * show it:
 *
 *   ## Plan       a checklist of `- [ ]` and `- [x]` lines
 *
 * Nothing here validates a doc. A doc with no Plan heading just has no plan. What a step of the plan
 * says, and how one is ticked, is in plan.ts.
 */

export type DocParts = {
  /** The markdown under the Plan heading, or null when the doc has none. */
  plan: string | null;
  planDone: number;
  planTotal: number;
  /** Everything else, in its original order. */
  rest: string;
};

export const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
/** A line that opens or closes a code block. Backticks with another one later on their line only set words apart. */
export const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/;
export const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s|$)/;
export const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
export const TABLE_ROW = /^\s*\|/;

function isPlan(headingText: string): boolean {
  return headingText.replace(/:$/, "").trim().toLowerCase() === "plan";
}

/** The marker of the code block that is open after a line, or null, when `open` was open before it. */
export function fenceAfter(line: string, open: string | null): string | null {
  const [, marker, rest] = FENCE.exec(line) ?? [];
  if (!marker) return open;
  if (open === null) return marker;
  return marker[0] === open[0] && marker.length >= open.length && rest.trim() === "" ? null : open;
}

/** Where the plan is among a doc's lines, and which lines are code, where nothing is a heading or a step. */
export function planLines(lines: string[]): { from: number; to: number; code: boolean[] } | null {
  let fence: string | null = null;
  const code = lines.map((line) => {
    const before = fence;
    fence = fenceAfter(line, before);
    return before !== null || fence !== null;
  });
  const heading = (line: string, index: number) => (code[index] ? null : HEADING.exec(line));
  // Only the first Plan counts.
  const at = lines.findIndex((line, index) => isPlan(heading(line, index)?.[2] ?? ""));
  if (at === -1) return null;
  // A heading at the same level or above closes the plan.
  const level = heading(lines[at], at)![1].length;
  const next = lines.findIndex((line, index) => index > at && (heading(line, index)?.[1].length ?? 7) <= level);
  return { from: at + 1, to: next === -1 ? lines.length : next, code };
}

export function splitDoc(file: string): DocParts {
  const lines = docOf(file).split("\n");
  const found = planLines(lines);
  if (!found) return { plan: null, planDone: 0, planTotal: 0, rest: lines.join("\n").trim() };
  const plan = lines.slice(found.from, found.to);
  const tasks = plan.flatMap((line, index) => (found.code[found.from + index] ? [] : (TASK.exec(line)?.[1] ?? [])));
  return {
    plan: plan.join("\n").trim(),
    planDone: tasks.filter((box) => box !== " ").length,
    planTotal: tasks.length,
    // The heading itself is shown by the screen's own label.
    rest: [...lines.slice(0, found.from - 1), ...lines.slice(found.to)].join("\n").trim(),
  };
}

/** A heading of a doc's free text, for the line of links above the doc. */
export type DocHeading = {
  /** The line the heading is on, counted from 1, in the text that was given. */
  line: number;
  /** 1 for `#`, 2 for `##`, and so on. */
  level: number;
  /** The heading as plain words, without the marks markdown puts around them. */
  text: string;
  /** What a link to the heading ends in. No two headings of one doc share one. */
  id: string;
};

/** A heading's words without markdown's marks: links keep their text, and emphasis and code lose their signs. */
function plainWords(heading: string): string {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/(\*\*|__|~~|[*`])/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The headings of a doc's text, in order, each with an id to link to. Only headings written with
 * `#` at the start of a line count, and none inside a code block: those are the ones a thread
 * means as the doc's sections. The screen puts each id on the heading on that line, so a link
 * always lands on the heading it names.
 */
export function docHeadings(text: string): DocHeading[] {
  const headings: DocHeading[] = [];
  const taken = new Set<string>();
  let fence: string | null = null;

  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((line, index) => {
      const before = fence;
      fence = fenceAfter(line, before);
      if (before !== null || fence !== null) return;
      const heading = HEADING.exec(line);
      if (!heading) return;
      const words = plainWords(heading[2]);
      if (!words) return;
      const base = words.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "part";
      // A second "Rules" becomes rules-2. A heading that is itself "Rules 2" may hold that already, so the
      // number goes up until the id is one no heading has.
      let id = `doc-${base}`;
      for (let count = 2; taken.has(id); count += 1) id = `doc-${base}-${count}`;
      taken.add(id);
      headings.push({ line: index + 1, level: heading[1].length, text: words, id });
    });
  return headings;
}

/** One piece of a doc a reader takes in at once: a heading, a paragraph, a list item, a table row or a code block. */
export type DocBlock = {
  /** The line it starts on, counted from 1, in the text that was given. */
  line: number;
  /** The heading it sits under, as plain words. For a heading that is the heading itself. */
  section: string | null;
  heading: boolean;
  /** For a step of a checklist, whether it is ticked. */
  ticked: boolean | null;
  /** As the screen shows it, on one line and without markdown's marks. */
  text: string;
  /** As it was written, on one line. It still has what the screen leaves out, such as where a link goes. */
  source: string;
};

const onOneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The pieces of a doc's text, in order. A piece with no letter or digit in it (a rule, a table's dashes) is left out. */
export function docBlocks(text: string): DocBlock[] {
  const blocks: DocBlock[] = [];
  let section: string | null = null;
  let fence: string | null = null;
  let open: { line: number; lines: string[]; code: boolean } | null = null;

  const close = () => {
    if (!open) return;
    const { line, lines, code } = open;
    open = null;
    const [first] = lines;
    const task = code ? null : TASK.exec(first);
    const words = code
      ? lines.slice(1).filter((each) => !FENCE.test(each)).join(" ")
      : TABLE_ROW.test(first)
        ? plainWords(first.replace(/^\s*\||\|\s*$/g, "")).replace(/\s*\|\s*/g, " · ")
        : plainWords(lines.map((each) => each.replace(/^\s*>\s?/, "")).join(" ").replace(task ? TASK : ITEM, ""));
    const block = { line, section, heading: false, ticked: task ? task[1] !== " " : null, text: onOneLine(words), source: onOneLine(lines.join(" ")) };
    if (/[\p{L}\p{N}]/u.test(block.source)) blocks.push(block);
  };
  const add = (line: string, number: number, code = false) => {
    if (open) open.lines.push(line);
    else open = { line: number, lines: [line], code };
  };

  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((line, index) => {
      const before = fence;
      fence = fenceAfter(line, before);
      if (before !== null) {
        add(line, index + 1);
        if (fence === null) close();
        return;
      }
      if (fence !== null) {
        close();
        add(line, index + 1, true);
        return;
      }
      const heading = HEADING.exec(line);
      if (heading || line.trim() === "" || ITEM.test(line) || TABLE_ROW.test(line)) close();
      if (heading) {
        const words = plainWords(heading[2]);
        section = words || null;
        if (words) blocks.push({ line: index + 1, section, heading: true, ticked: null, text: words, source: onOneLine(heading[2]) });
      } else if (line.trim() !== "") {
        add(line, index + 1);
      }
    });
  close();
  return blocks;
}
