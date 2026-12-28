import type { CiCheck, CiState, PullFacts, Reviewer, ReviewerSaid } from "@/lib/facts";

import { Glyph, type Mark } from "./glyph";
import { LocalTime } from "./local-time";

/**
 * What GitHub says of a step's pull request beside the checks the chain runs on: its size, each
 * check on its last commit, and who reviewed it. They are lines of the step's list (dt and dd).
 */

const number = new Intl.NumberFormat("en-US");
export const some = (n: number, one: string) => `${number.format(n)} ${n === 1 ? one : `${one}s`}`;

/** Lines added and removed. */
export function Lines({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="lines">
      <span className="add">+{number.format(added)}</span> <span className="del">−{number.format(removed)}</span>
      <span className="vh"> lines</span>
    </span>
  );
}

const NOT_READ = <span className="mu">could not be read from GitHub</span>;

/** How big a pull request is, on a step's first line. */
export function Size({ facts }: { facts: PullFacts }) {
  return (
    <span className="size sm">
      <Lines added={facts.additions} removed={facts.deletions} /> <span className="mu">{some(facts.files, "file")}</span>
    </span>
  );
}

export function FactLines({ facts }: { facts: PullFacts }) {
  return (
    <>
      <dt>CI</dt>
      <dd className="ci"><Ci checks={facts.ci} /></dd>
      <dt>Reviews</dt>
      <dd>
        <Reviews reviewers={facts.reviewers} />
        {facts.reviewers && facts.commented && facts.commented.length > 0 && <p className="mu">Only commented: {facts.commented.join(", ")}</p>}
      </dd>
      {facts.openedAt && (
        <>
          <dt>Opened</dt>
          <dd>
            <LocalTime iso={facts.openedAt} />
            {facts.author && <> by {facts.author}</>}, {some(facts.commits, "commit")}
            {facts.branch && (
              <>
                {" "}
                on <span className="mono">{facts.branch}</span>
              </>
            )}
            {/* Only a base that is not the usual one says something. */}
            {facts.base && facts.base !== "main" && facts.base !== "master" && (
              <>
                {" "}
                into <span className="mono">{facts.base}</span>
              </>
            )}
            {facts.mergedAt && (
              <>
                , merged <LocalTime iso={facts.mergedAt} />
              </>
            )}
          </dd>
        </>
      )}
    </>
  );
}

const CI_MARK: Record<CiState, Mark> = { passed: "yes", failed: "no", running: "running", skipped: "skipped", later: "clock" };
const CI_WORD: Record<CiState, string> = { passed: "passed", failed: "failed", running: "running", skipped: "skipped", later: "waiting its turn" };
/** What needs a look comes first. */
const CI_ORDER: CiState[] = ["failed", "running", "later", "passed", "skipped"];

/** How many checks or reviewers a brief list names. It is for the card over a link, which cannot be scrolled, so it says how many more there are. */
const BRIEF = 5;
const andMore = (n: number) => n > 0 && <li className="mu">and {number.format(n)} more</li>;

/** The checks on the last commit: how many came out which way, and each by its name. `brief` names only those that have not passed, the failed ones first. */
export function Ci({ checks, brief = false }: { checks: CiCheck[] | null; brief?: boolean }) {
  if (checks === null) return NOT_READ;
  if (checks.length === 0) return <span className="mu">no checks on the last commit</span>;
  const of = (state: CiState) => checks.filter((check) => check.state === state);
  const named = CI_ORDER.filter((state) => !brief || (state !== "passed" && state !== "skipped")).flatMap(of);
  const shown = brief ? named.slice(0, BRIEF) : named;
  return (
    <>
      <span className="tally">
        {CI_ORDER.filter((state) => of(state).length > 0).map((state) => (
          <span key={state} className={`c-${state}`}>
            {of(state).length} {CI_WORD[state]}
          </span>
        ))}
      </span>
      {shown.length > 0 && (
        <ul className="marks">
          {shown.map((check, index) => (
            <li key={index} className={`c-${check.state}`}>
              <Glyph mark={CI_MARK[check.state]} />
              {check.url ? (
                <a href={check.url} rel="noreferrer noopener">
                  {check.name}
                </a>
              ) : (
                check.name
              )}
              <span className="vh"> {CI_WORD[check.state]}</span>
            </li>
          ))}
          {andMore(named.length - shown.length)}
        </ul>
      )}
    </>
  );
}

const SAID_MARK: Record<ReviewerSaid, Mark> = {
  approved: "yes",
  changes: "no",
  dismissed: "skipped",
  clear: "yes",
  fix: "no",
  reviewed: "yes",
  quiet: "yes",
  reviewing: "running",
  asked: "empty",
};
const SAID_WORD: Record<ReviewerSaid, string> = {
  approved: "approved",
  changes: "asked for changes",
  dismissed: "review dismissed",
  clear: "clear",
  fix: "fix first",
  reviewed: "reviewed",
  quiet: "nothing to say",
  reviewing: "reviewing now",
  asked: "asked, no review yet",
};

const SAID_CLASS: Partial<Record<ReviewerSaid, string>> = { changes: "c-failed", fix: "c-failed", approved: "c-passed", clear: "c-passed", reviewing: "c-running" };

const wantsWork = (one: Reviewer) => one.said === "changes" || one.said === "fix" || one.open > 0;

/** Who reviewed, what each said last, and how many of their threads are open. `brief` keeps the list short, and those who want something changed on it. */
export function Reviews({ reviewers, brief = false }: { reviewers: Reviewer[] | null; brief?: boolean }) {
  if (reviewers === null) return NOT_READ;
  if (reviewers.length === 0) return <span className="mu">nobody has reviewed yet</span>;
  const cut = brief && reviewers.length > BRIEF;
  const shown = cut ? [...reviewers.filter(wantsWork), ...reviewers.filter((one) => !wantsWork(one))].slice(0, BRIEF) : reviewers;
  return (
    <ul className="revs">
      {shown.map((one) => (
        <li key={one.login} className={SAID_CLASS[one.said]}>
          <Glyph mark={SAID_MARK[one.said]} />
          <b>{one.login}</b> <span className={one.said === "reviewing" ? undefined : "mu"}>{SAID_WORD[one.said]}</span>
          {one.open + one.resolved > 0 && (
            <span className="threads">
              <span className={one.open > 0 ? "open" : "mu"}>{one.open} open</span> <span className="mu">· {one.resolved} resolved</span>
            </span>
          )}
        </li>
      ))}
      {andMore(reviewers.length - shown.length)}
    </ul>
  );
}
