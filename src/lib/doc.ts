/**
 * A doc is free text that a thread writes however the work needs. Two parts of
 * it have a fixed shape so the screen can show them:
 *
 *   ## Plan       a checklist of `- [ ]` and `- [x]` lines
 *   ## PR chain   an ordered list of pull requests, in merge order
 *
 * Nothing here validates a doc. A doc with no Plan heading just has no plan.
 */

export type DocParts = {
  /** The markdown under the Plan heading, or null when the doc has none. */
  plan: string | null;
  planDone: number;
  planTotal: number;
  /** The markdown under the PR chain heading, or null when the doc has none. */
  chain: string | null;
  /** Everything else, in its original order. */
  rest: string;
};

const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s|$)/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/;
const TABLE_ROW = /^\s*\|/;

type Fixed = "plan" | "chain";

function fixedPart(headingText: string): Fixed | null {
  const name = headingText.replace(/:$/, "").trim().toLowerCase();
  if (name === "plan") return "plan";
  if (name === "pr chain") return "chain";
  return null;
}

export function splitDoc(body: string): DocParts {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const taken: Record<Fixed, string[] | null> = { plan: null, chain: null };
  const rest: string[] = [];

  let fence: string | null = null; // the marker that opened the code block we are in
  let open: { part: Fixed; level: number } | null = null;
  let planDone = 0;
  let planTotal = 0;

  for (const line of lines) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
    }
    const inCode = fence !== null || fenceMatch !== null;

    const heading = inCode ? null : HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      // A heading at the same level or above closes the fixed part we were in.
      if (open && level <= open.level) open = null;
      const part: Fixed | null = open ? null : fixedPart(heading[2]);
      // Only the first Plan and the first PR chain count.
      if (part && taken[part] === null) {
        taken[part] = [];
        open = { part, level };
        continue; // the heading itself is shown by the screen's own label
      }
    }

    if (open) {
      taken[open.part]!.push(line);
      if (open.part === "plan" && !inCode) {
        const task = TASK.exec(line);
        if (task) {
          planTotal += 1;
          if (task[1] !== " ") planDone += 1;
        }
      }
    } else {
      rest.push(line);
    }
  }

  const text = (part: string[] | null) => (part === null ? null : part.join("\n").trim());
  return {
    plan: text(taken.plan),
    planDone,
    planTotal,
    chain: text(taken.chain),
    rest: rest.join("\n").trim(),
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
      const fenceMatch = FENCE.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (fence === null) fence = marker;
        else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
        return;
      }
      if (fence !== null) return;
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
      const marker = FENCE.exec(line)?.[1];
      if (fence !== null) {
        add(line, index + 1);
        if (marker && marker[0] === fence[0] && marker.length >= fence.length) {
          fence = null;
          close();
        }
        return;
      }
      if (marker) {
        close();
        fence = marker;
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
