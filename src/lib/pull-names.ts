import type { PhrasingContent, Root } from "mdast";
import { SKIP, visit } from "unist-util-visit";

import { prUrl, type PrName } from "./chain";

/**
 * Pull requests that a doc names in plain text, the way threads write them: "api#24", or
 * "acme/api#24" in full. The screen makes a link of each one, and the doc stays as it was written.
 *
 * Only a repository that a merge chain has can be named, so a word that happens to look like a name
 * does not become a link to somewhere strange. A number alone, "#24", stays text: it does not say
 * of which repository.
 */

/** The repository that each name means, in full, by the name in lower case. */
export type Repos = ReadonlyMap<string, string>;

const shortName = (repo: string) => repo.slice(repo.indexOf("/") + 1).toLowerCase();

/** Every name of the given repositories: the full name of each, and its short one unless two of them share it. */
export function repoNames(repos: Iterable<string>): Repos {
  const full = new Map(Array.from(repos, (repo) => [repo.toLowerCase(), repo]));
  const all = [...full.values()];
  const alone = all.filter((repo) => all.filter((other) => shortName(other) === shortName(repo)).length === 1);
  return new Map([...full, ...alone.map((repo) => [shortName(repo), repo] as const)]);
}

// What stands before a name, and what may not follow it. "api#24/web#7" names two pull requests, but
// "x/api#24" is not of the api that is known. JavaScript and Postgres both read these.
const BEFORE = String.raw`^|[^\w.#/-]|#\d+/`;
const END = String.raw`(?!\w)`;
const NAMED = new RegExp(String.raw`(?<=${BEFORE})((?:[A-Za-z0-9][A-Za-z0-9-]*/)?[A-Za-z0-9._-]+)#([1-9]\d{0,8})${END}`, "g");

/** The text cut up into what names a pull request and what stands between. null when it names none. */
function pieces(text: string, repos: Repos): PhrasingContent[] | null {
  const found: PhrasingContent[] = [];
  let end = 0;
  for (const match of text.matchAll(NAMED)) {
    const repo = repos.get(match[1].toLowerCase());
    if (!repo) continue;
    if (match.index > end) found.push({ type: "text", value: text.slice(end, match.index) });
    end = match.index + match[0].length;
    found.push({ type: "link", url: prUrl({ repo, pr: Number(match[2]) }), children: [{ type: "text", value: match[0] }] });
  }
  if (!found.length) return null;
  if (end < text.length) found.push({ type: "text", value: text.slice(end) });
  return found;
}

/** Makes a link of each pull request the text names. What is code, or in a link already, stays as it is. */
export function linkPulls(repos: Repos) {
  return () => (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.type === "link" || node.type === "linkReference") return SKIP;
      if (node.type !== "text" || !parent || index === undefined) return;
      const found = pieces(node.value, repos);
      if (!found) return;
      parent.children.splice(index, 1, ...(found as typeof parent.children));
      return [SKIP, index + found.length];
    });
  };
}

/** A name as markdown may hold it: each sign in it with or without a backslash before it, as in "api\#24". */
const written = (name: string) => name.replace(/[^a-z0-9]/gi, (sign) => String.raw`\\?[${sign}]`);

/**
 * What finds the pull request's name in a doc's markdown, as a Postgres expression that ignores case.
 * null when no name means its repository. It takes in what stands before the name and does not look
 * behind for it, which Postgres does thirty times slower.
 */
export function namePattern({ repo, pr }: PrName, repos: Repos): string | null {
  const names = [...repos].filter(([, full]) => full.toLowerCase() === repo.toLowerCase()).map(([name]) => written(name));
  return names.length ? `(?:${BEFORE})(?:${names.join("|")})${written("#")}${pr}${END}` : null;
}
