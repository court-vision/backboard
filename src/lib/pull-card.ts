import { readPull, stepOf, type PrName, type Step } from "./chain";
import { stepLook, whyBad, type StepLook } from "./chain-status";
import type { Sql } from "./db";
import type { GitHub, Pull } from "./github";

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
 * Whether a chain has a pull request, or a doc links to it, in any version of
 * it. The server's token can see more than who is signed in can on GitHub, so
 * nothing is read with it that Backboard itself does not lead to.
 */
async function leadsTo(db: Sql, { repo, pr }: PrName): Promise<boolean> {
  const address = `github\\.com/${repo.replaceAll(".", "\\.")}/pull/${pr}(?![0-9])`;
  const [{ found }] = await db.query<{ found: boolean }>(
    `select exists (select 1 from chain_steps where lower(repo) = lower($1) and pr = $2)
         or exists (select 1 from docs where body ~* $3) as found`,
    [repo, pr, address],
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
