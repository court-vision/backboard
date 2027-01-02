import { readPull, stepOf, type PrName, type Step } from "./chain";
import { stepLook, whyBad, type StepLook } from "./chain-status";
import type { Sql } from "./db";
import type { GitHub, Pull } from "./github";
import { namePattern, repoNames } from "./pull-names";

/**
 * What the card over a link to a pull request says (components/pull-tip.tsx).
 *
 * A pull request that a merge chain has is kept with its step, and GitHub's
 * reports keep it true, so it is answered from there. Any other, such as one a
 * doc links to, is read from GitHub when it is asked for.
 */
export type PullCard = PrName &
  Pick<Step, "title" | "summary" | "facts"> & {
    look: StepLook["look"];
    /** Where it stands, in a word or two. */
    word: string;
    /** Why it cannot go on, when someone has to act. */
    why: string | null;
    /** The row whose merge chain it is in. */
    row: { id: string; title: string } | null;
  };

function standsOnGitHub(pull: Pull): Pick<PullCard, "look" | "word" | "why"> {
  if (pull.merged) return { look: "done", word: "Merged", why: null };
  if (pull.state === "closed") return { look: "idle", word: "Closed", why: null };
  return { look: "idle", word: pull.draft ? "Draft" : "Open", why: pull.mergeable === false ? "Conflicts with its base branch" : null };
}

/**
 * Whether a chain has a pull request, or a doc links to it or names it, in any
 * version of the doc. The server's token can see more than who is signed in can
 * on GitHub, so nothing is read with it that Backboard itself does not lead to.
 */
async function leadsTo(db: Sql, name: PrName): Promise<boolean> {
  const chained = await db.query<{ repo: string; pr: number }>(`select distinct repo, pr from chain_steps`);
  if (chained.some(({ repo, pr }) => repo.toLowerCase() === name.repo.toLowerCase() && Number(pr) === name.pr)) return true;
  const address = `github\\.com/${name.repo.replaceAll(".", "\\.")}/pull/${name.pr}(?![0-9])`;
  const named = namePattern(name, repoNames(chained.map((step) => step.repo)));
  const [{ found }] = await db.query<{ found: boolean }>(
    `select exists (select 1 from docs where body ~* $1) or exists (select 1 from design_doc_versions where body ~* $1) as found`,
    [named ? `${address}|${named}` : address],
  );
  return found;
}

/**
 * null when nothing on Backboard leads to the pull request, GitHub has no such
 * one, or the token cannot see it. `github` is null when the server holds no token.
 */
export async function pullCard(db: Sql, github: GitHub | null, name: PrName): Promise<PullCard | "no token" | null> {
  const found = await stepOf(db, name);
  if (found) {
    const { step, row } = found;
    const { look, word } = stepLook(step);
    // "Done" is a step's word. Of a pull request it says that it was merged.
    const stands = { look, word: look === "done" ? "Merged" : word, why: whyBad(step) };
    return { repo: step.repo, pr: step.pr, title: step.title, summary: step.summary, facts: step.facts, ...stands, row };
  }
  if (!(await leadsTo(db, name))) return null;
  if (!github) return "no token";
  const read = await readPull(github, name);
  if (!read) return null;
  const { pull, title, summary, facts } = read;
  return { ...name, title, summary, facts, ...standsOnGitHub(pull), row: null };
}
