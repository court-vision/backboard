/**
 * What a pull request does and why it matters, taken from the pull request
 * itself: the first paragraph of prose in its description. A thread writes
 * that description anyway and keeps it true as the pull request changes, so
 * the screen follows it and nothing about it is written in Backboard.
 *
 * The paragraph is shown whole. It is a blurb, usually a sentence or two, and
 * it may run longer when the pull request needs it.
 *
 * What comes before the first paragraph is skipped: comments, headings, a
 * line wholly in italics (a note on who asked), images, quotes, tables, rules
 * and code. Where a list comes first, its first item is the summary.
 */

/**
 * Only a paragraph that has run away is cut: past this many characters the
 * summary stops at the last sentence that fits, or failing that at a word,
 * and ends in "…" so the reader knows the description says more.
 */
export const MAX_SUMMARY = 600;

const HEADING = /^#{1,6}(\s|$)/;
const RULE = /^(-{3,}|\*{3,}|_{3,}|={3,})$/;
const ITEM = /^(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/;
// A single _ or * at both ends: the whole paragraph is in italics.
const ALL_ITALIC = /^([_*])(?!\1)[\s\S]*[^_*\s]\1$/;

/** Markdown and HTML taken off a paragraph, so it reads as plain words. */
function plain(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links, to their words
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, "$1") // a bare address in angle brackets
    .replace(/<\/?[A-Za-z][^>]*>/g, " ") // HTML tags
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2") // bold
    .replace(/(?<![A-Za-z0-9*])\*(?=\S)([^*]*?\S)\*(?![A-Za-z0-9*])/g, "$1") // italics with *
    .replace(/(?<![A-Za-z0-9_])_(?=\S)([^_]*?\S)_(?![A-Za-z0-9_])/g, "$1") // italics with _, never the _ inside a name
    .replace(/`+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cut(text: string): string {
  if (text.length <= MAX_SUMMARY) return text;
  let end = -1;
  const sentenceEnd = /[.!?](?=\s)/g;
  // Room is kept for the " …" that follows the last sentence.
  for (let match = sentenceEnd.exec(text); match && match.index < MAX_SUMMARY - 2; match = sentenceEnd.exec(text)) end = match.index + 1;
  if (end > 0) return `${text.slice(0, end)} …`;
  const space = text.lastIndexOf(" ", MAX_SUMMARY - 1);
  return `${text.slice(0, space > 0 ? space : MAX_SUMMARY - 1).replace(/[\s,;:.]+$/, "")}…`;
}

export function summaryOf(description: string | null | undefined): string | null {
  if (!description) return null;
  const text = description
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm, "\n");
  for (const block of text.split(/\n[ \t]*\n/)) {
    // A heading with words right under it, and no empty line between, is still a heading and then words.
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !HEADING.test(line) && !RULE.test(line));
    if (lines.length === 0) continue;
    if (lines[0].startsWith("|") || lines[0].startsWith(">")) continue;
    let words: string;
    if (ITEM.test(lines[0])) {
      const next = lines.findIndex((line, index) => index > 0 && ITEM.test(line));
      words = lines.slice(0, next === -1 ? lines.length : next).join(" ").replace(ITEM, "");
    } else {
      words = lines.join(" ");
    }
    if (ALL_ITALIC.test(words)) continue;
    const said = plain(words);
    if (/[\p{L}\p{N}]/u.test(said)) return cut(said);
  }
  return null;
}
