import { checkLabel, type CheckState, type Verdict } from "@/lib/checks";
import { prName, prUrl, type Chain, type Step, type StepState } from "@/lib/chain";
import { chainStatus, type ChainState } from "@/lib/chain-status";
import type { Term } from "@/lib/search";
import { FOUND_ID, type View } from "@/lib/view";

import { ChainGraph, stepId } from "./chain-graph";
import { Glyph, type Mark } from "./glyph";
import { Ago, LocalTime } from "./local-time";
import { FactLines, Lines, Size } from "./pull-facts";
import { Marked } from "./results";
import { ViewFields } from "./view-fields";

const STATE: Record<StepState, string> = {
  pending: "Waits for the steps before it",
  waiting: "Waiting on its checks",
  blocked: "Blocked",
  ready: "Ready to merge",
  merging: "Merging",
  merged: "Merged, deploying",
  done: "Done",
  failed: "Failed",
};

/** How a step's state is tinted. The words beside it say the state: the tint only helps the eye find it. */
const TONE: Record<StepState, string> = {
  pending: "t-idle",
  waiting: "t-go",
  blocked: "t-bad",
  ready: "t-you",
  merging: "t-live",
  merged: "t-live",
  done: "t-done",
  failed: "t-bad",
};

/** The same for the chain as a whole. A chain that is ready waits for the owner's press, so it is tinted as his. */
export const CHAIN_TONE: Record<ChainState, string> = {
  unread: "t-idle",
  blocked: "t-bad",
  checking: "t-go",
  ready: "t-you",
  running: "t-live",
  done: "t-done",
};

/** What a ready check says when the pull request was merged before the check was ever read. */
const MERGED_UNREAD = "not read before the merge";

const PROBLEMS: Record<string, string> = {
  "no-token": "Nothing was done: BACKBOARD_GITHUB_TOKEN is not set on the server, so GitHub cannot be read.",
  unread: "GitHub could not be read for every step. The steps it could not read are unchanged.",
  "bad-token":
    "GitHub turned the token away (401), so nothing was read. It has expired or was revoked: make a new one and set BACKBOARD_GITHUB_TOKEN.",
  forbidden:
    "GitHub refused a read (403), so some steps are unchanged. Either the token lacks access the chain needs (a classic token needs the repo and workflow scopes), or GitHub is holding requests back for a minute.",
  gone: "Nothing was done: this row has no chain.",
};

type Props = {
  chain: Chain;
  /** Whether the server holds a GitHub token, so the chain can read and merge. */
  canRun: boolean;
  /** Whether GitHub reports here, so the chain moves without a press. */
  hasWebhook: boolean;
  /** The server's clock when it drew the page. */
  now: number;
  /** What went wrong with the last button press, if anything. */
  problem?: string;
  view: View;
  /** The words of the search, to mark in what each pull request does. */
  terms: Term[];
  /** The step that answers the search best, by its place in the chain. */
  found?: number;
};

type Namer = (step: Step) => string;

/**
 * How the screen names a step's pull request. When every step of the chain is in one owner's
 * repositories, the owner's name says nothing and is left off: `features#27`, not
 * `court-vision/features#27`. The link still goes to the full address.
 */
function namer(chain: Chain): Namer {
  const owners = new Set(chain.steps.map((step) => step.repo.split("/")[0]));
  return owners.size === 1 ? (step) => prName(step).slice(prName(step).indexOf("/") + 1) : prName;
}

/**
 * Where a step stands, in the owner's words. A step that was never read says
 * so: until GitHub is read, Backboard does not know whether its pull request
 * is open, ready or long merged. A step that waits names what it waits for.
 */
function standing(step: Step, chain: Chain, name: Namer): string {
  if (step.state !== "pending") return STATE[step.state] ?? step.state;
  if (step.checkedAt === null) return "Not read from GitHub yet";
  const byKey = new Map(chain.steps.map((other) => [other.key, other]));
  const waitsFor = step.after.flatMap((key) => {
    const other = byKey.get(key);
    return other && other.state !== "done" ? [name(other)] : [];
  });
  return waitsFor.length ? `Waits for ${waitsFor.join(", ")}` : STATE.pending;
}

/** A row's merge chain: its status, its graph, its buttons, and its steps with what GitHub says of each pull request. */
export function ChainSection({ chain, canRun, hasWebhook, now, problem, view, terms, found }: Props) {
  const name = namer(chain);
  const { state, label, why, done, total } = chainStatus(chain, name);
  const finished = state === "done";
  const started = chain.startedAt !== null;
  const unread = chain.steps.filter((step) => step.checkedAt === null).length;
  // When every step belongs to the same plan step, say it once for the chain, not on each step.
  const plans = new Set(chain.steps.map((step) => step.plan ?? ""));
  const onePlan = plans.size === 1 && !plans.has("") ? [...plans][0] : null;
  const facts = chain.steps.flatMap((step) => step.facts ?? []);
  const sum = (part: "additions" | "deletions") => facts.reduce((all, one) => all + one[part], 0);
  const read = chain.steps.flatMap((step) => step.checkedAt ?? []).sort().at(-1);

  return (
    <section className="blk" aria-labelledby="chain-h">
      <div className="blk-h">
        <h3 className="h" id="chain-h">
          Merge chain
        </h3>
        <span className={`chip ${CHAIN_TONE[state]}`}>{label}</span>
        <span className="mu sm">
          {done} of {total} done
        </span>
        <span className="grow" />
        {/* A finished chain has nothing left to merge. GitHub is only read again for one that finished before its details were kept. */}
        {canRun && (!finished || facts.length < total) && (
          <form className="acts" method="post" action="/api/chain">
            <input type="hidden" name="row" value={chain.rowId} />
            <ViewFields view={view} />
            {!started && !finished && (
              <button className={`btn${state === "blocked" ? "" : " pri"}`} type="submit" name="do" value="start">Merge chain</button>
            )}
            {started && !finished && (
              <button className="btn" type="submit" name="do" value="stop">Stop</button>
            )}
            <button className="btn" type="submit" name="do" value="check">{finished ? "Read details" : "Check again"}</button>
          </form>
        )}
      </div>
      {problem && PROBLEMS[problem] && <p className="note" role="alert">{PROBLEMS[problem]}</p>}

      <ChainGraph chain={chain} name={name} />

      {why.length > 0 && (
        <ul className={`why sm${state === "blocked" ? " bad" : ""}`}>
          {why.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <p className="meta mu sm">
        {facts.length === total && (
          <span>
            <Lines added={sum("additions")} removed={sum("deletions")} /> in {total} pull {total === 1 ? "request" : "requests"}
          </span>
        )}
        {started && (
          <span>
            Started <LocalTime iso={chain.startedAt!} />
            {chain.startedBy && <> by {chain.startedBy}</>}
          </span>
        )}
        {read && !finished && (
          <span>
            GitHub read <Ago iso={read} now={now} sentence />
          </span>
        )}
      </p>
      {unread > 0 && !started && (
        <p className="sm">
          GitHub has not been read for {unread === total ? "these steps" : `${unread} of the steps`} yet, so the count may be
          behind.{canRun && <> Check again reads them and merges nothing.</>}
        </p>
      )}
      {onePlan && (
        <p>
          <span className="mu">For the plan step:</span> {onePlan}
        </p>
      )}

      <ol className="box steps">
        {chain.steps.map((step, index) => (
          <li key={step.key} className="step" id={stepId(step.key)}>
            {/* A step that is done folds to one line. Any other step is open, with what its pull request does and what it waits for. */}
            <details id={index === found ? FOUND_ID : undefined} open={step.state !== "done" || index === found}>
              <summary>
                <span className="car" aria-hidden="true" />
                <a className="mono" href={prUrl(step)} rel="noreferrer noopener" title={prName(step)}>{name(step)}</a>
                <span className={`chip ${TONE[step.state] ?? "t-go"}`}>{standing(step, chain, name)}</span>
                {step.title && <span className="step-t"><Marked text={step.title} terms={terms} /></span>}
                {step.facts && <Size facts={step.facts} />}
              </summary>
              <div className="step-b">
                {/* What the pull request does, in its own words: the opening of its description. */}
                {step.summary && <p className="summary"><Marked text={step.summary} terms={terms} /></p>}
                <dl className="checks sm">
                  {step.facts ? (
                    <FactLines facts={step.facts} />
                  ) : (
                    <>
                      <dt>Details</dt>
                      <dd className="mu">not read from GitHub yet</dd>
                    </>
                  )}
                  {step.plan && !onePlan && (
                    <>
                      <dt>Plan step</dt>
                      <dd>{step.plan}</dd>
                    </>
                  )}
                  {step.method !== "merge" && (
                    <>
                      <dt>Merged by</dt>
                      <dd>{step.method}</dd>
                    </>
                  )}
                  <dt>Ready when</dt>
                  <dd>
                    <Checks
                      step={step}
                      declared={step.ready}
                      extra={["open"]}
                      unread={step.mergeSha ? MERGED_UNREAD : "not read yet"}
                    />
                  </dd>
                  {/* With no check declared, the merge is all there is to it. */}
                  {(step.done.length > 0 || step.mergeSha) && (
                    <>
                      <dt>Done when</dt>
                      <dd><Checks step={step} declared={step.done} extra={["merged"]} unread="after the merge" /></dd>
                    </>
                  )}
                </dl>
              </div>
            </details>
          </li>
        ))}
      </ol>

      {!canRun && <p className="sm">The chain cannot read GitHub or merge until BACKBOARD_GITHUB_TOKEN is set on the server.</p>}
      {canRun && !started && !finished && (
        <p className="mu sm">
          Merge chain merges each step once the steps before it are done and its checks pass. It keeps going as GitHub
          reports in, until every step is done or you stop it.
        </p>
      )}
      {canRun && !hasWebhook && !finished && (
        <p className="sm">
          GitHub does not report here yet (GITHUB_WEBHOOK_SECRET is not set), so the chain only moves when you press
          Check again.
        </p>
      )}
    </section>
  );
}

const CHECK_MARK: Record<CheckState, Mark> = { met: "yes", waiting: "empty", failed: "no" };

/** The declared checks of one list with what each said last, plus the built-in ones that had something to say. */
function Checks({ step, declared, extra, unread }: { step: Step; declared: string[]; extra: string[]; unread: string }) {
  const said = new Map(step.checks.map((verdict) => [verdict.check, verdict]));
  const shown: { label: string; verdict?: Verdict }[] = [
    ...extra.flatMap((check) => (said.has(check) ? [{ label: said.get(check)!.label, verdict: said.get(check) }] : [])),
    ...declared.map((check) => ({ label: checkLabel(check), verdict: said.get(check) })),
  ];
  if (shown.length === 0) return <span className="mu">nothing more</span>;
  // A pull request merged before Backboard ever read it: what its checks said then is not known, and saying
  // so once is enough.
  if (step.mergeSha && shown.every(({ verdict }) => !verdict) && unread === MERGED_UNREAD) {
    return <span className="mu">merged before Backboard read it</span>;
  }
  return (
    <ul className="marks">
      {shown.map(({ label, verdict }, index) => (
        <li key={index} className={verdict?.state === "failed" ? "c-failed" : verdict?.state === "met" ? "c-passed" : undefined}>
          <Glyph mark={verdict ? CHECK_MARK[verdict.state] : "empty"} />
          {label}: {verdict?.state === "failed" ? <b>{verdict.note}</b> : verdict?.state === "met" ? verdict.note : <span className="mu">{verdict ? verdict.note : unread}</span>}
        </li>
      ))}
    </ul>
  );
}
