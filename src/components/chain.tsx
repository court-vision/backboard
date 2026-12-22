import { checkLabel, type Verdict } from "@/lib/checks";
import { prName, prUrl, type Chain, type Step, type StepState } from "@/lib/chain";
import type { Term } from "@/lib/search";
import { FOUND_ID, type View } from "@/lib/view";

import { LocalTime } from "./local-time";
import { Marked } from "./results";
import { ViewFields } from "./view-fields";

const STATE: Record<StepState, string> = {
  pending: "Waits for the steps before it",
  waiting: "Waiting on its checks",
  blocked: "Blocked",
  ready: "Ready to merge",
  merging: "Merging",
  merged: "Merged, not done yet",
  done: "Done",
  failed: "Failed",
};

/** How a step's state is tinted. The words beside it say the state: the tint only helps the eye find it. */
const TONE: Record<StepState, string> = {
  pending: "t-idle",
  waiting: "t-go",
  blocked: "t-bad",
  ready: "t-you",
  merging: "t-go",
  merged: "t-go",
  done: "t-done",
  failed: "t-bad",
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

/** A row's merge chain: where it stands, its buttons, and its steps with where each stands. */
export function ChainSection({ chain, canRun, hasWebhook, problem, view, terms, found }: Props) {
  const total = chain.steps.length;
  const done = chain.steps.filter((step) => step.state === "done").length;
  const finished = done === total;
  const started = chain.startedAt !== null;
  const unread = chain.steps.filter((step) => step.checkedAt === null).length;
  const byKey = new Map(chain.steps.map((step) => [step.key, step]));
  // When every step belongs to the same plan step, say it once for the chain, not on each step.
  const plans = new Set(chain.steps.map((step) => step.plan ?? ""));
  const onePlan = plans.size === 1 && !plans.has("") ? [...plans][0] : null;
  const name = namer(chain);

  return (
    <section className="blk" aria-labelledby="chain-h">
      <div className="blk-h">
        <h3 className="h" id="chain-h">
          Merge chain
        </h3>
        <span className="mu sm">
          {finished ? (
            <>All {total} steps are done.</>
          ) : started ? (
            <>
              Running: {done} of {total} done. Started <LocalTime iso={chain.startedAt!} />
              {chain.startedBy && <> by {chain.startedBy}</>}.
            </>
          ) : (
            <>Not started. {done} of {total} done.</>
          )}
        </span>
        <span className="grow" />
        {canRun && !finished && (
          <form className="acts" method="post" action="/api/chain">
            <input type="hidden" name="row" value={chain.rowId} />
            <ViewFields view={view} />
            {!started && (
              <button className="btn pri" type="submit" name="do" value="start">Merge chain</button>
            )}
            {started && (
              <button className="btn" type="submit" name="do" value="stop">Stop</button>
            )}
            <button className="btn" type="submit" name="do" value="check">Check again</button>
          </form>
        )}
      </div>
      {problem && PROBLEMS[problem] && <p className="note" role="alert">{PROBLEMS[problem]}</p>}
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
          <li key={step.key} className="step" id={index === found ? FOUND_ID : undefined}>
            {/* A step that is done folds to one line. Any other step is open, with what its pull request does and what it waits for. */}
            <details open={step.state !== "done" || index === found}>
              <summary>
                <span className="car" aria-hidden="true" />
                <a className="mono" href={prUrl(step)} rel="noreferrer noopener" title={prName(step)}>{name(step)}</a>
                <span className={`chip ${TONE[step.state] ?? "t-go"}`}>{standing(step, chain, name)}</span>
                {step.title && <span className="step-t"><Marked text={step.title} terms={terms} /></span>}
              </summary>
              <div className="step-b">
                {/* What the pull request does, in its own words: the opening of its description. */}
                {step.summary && <p className="summary"><Marked text={step.summary} terms={terms} /></p>}
                <dl className="checks sm">
                  {step.plan && !onePlan && (
                    <>
                      <dt>Plan step</dt>
                      <dd>{step.plan}</dd>
                    </>
                  )}
                  {step.after.length > 0 && (
                    <>
                      <dt>Merges after</dt>
                      <dd>{step.after.map((key) => (byKey.has(key) ? name(byKey.get(key)!) : key)).join(", ")}</dd>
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
                  <dt>Done when</dt>
                  <dd><Checks step={step} declared={step.done} extra={["merged"]} unread="not read yet" /></dd>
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
    <>
      {shown.map(({ label, verdict }, index) => (
        <span key={index} className="check">
          {index > 0 && " · "}
          {label}:{" "}
          {!verdict ? (
            <span className="mu">{unread}</span>
          ) : verdict.state === "met" ? (
            verdict.note
          ) : verdict.state === "failed" ? (
            <b>{verdict.note}</b>
          ) : (
            <span className="mu">{verdict.note}</span>
          )}
        </span>
      ))}
    </>
  );
}
