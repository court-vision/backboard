import { checkLabel, type CheckState, type Verdict } from "@/lib/checks";
import { namer, prName, prUrl, type Chain, type Namer, type Step, type StepState } from "@/lib/chain";
import { behind, chainStatus, heldByReviews, waitsFor, type ChainState } from "@/lib/chain-status";
import { reviewCheck, reviewLabel } from "@/lib/reviews";
import { FOUND_ID } from "@/lib/view";
import { conditions, conditionWords, everyStep, isWait, isWaitedFor, waitState, type Condition, type Wait, type WaitState } from "@/lib/waits";

import { ChainButtons } from "./chain-buttons";
import { ChainGraph, stepId } from "./chain-graph";
import { Glyph, type Mark } from "./glyph";
import { Ago, LocalTime } from "./local-time";
import { FactLines, Lines, Size } from "./pull-facts";
import { ViewLink } from "./searching";
import { Until } from "./until";

const STATE: Record<Exclude<StepState, "waiting">, string> = {
  pending: "Waits for the steps before it",
  blocked: "Blocked",
  ready: "Ready to merge",
  merging: "Merging",
  merged: "Merged, deploying",
  stuck: "Merged, deploy stuck",
  done: "Done",
  failed: "Failed",
};

/** How a step's state is tinted. The words beside it say the state: the tint only helps the eye find it. */
const TONE: Record<StepState, string> = {
  pending: "t-idle",
  waiting: "t-wait",
  blocked: "t-bad",
  ready: "t-you",
  merging: "t-live",
  merged: "t-live",
  stuck: "t-bad",
  done: "t-done",
  failed: "t-bad",
};

/** The same for the chain as a whole. A chain that is ready waits for the owner's press, so it is tinted as his. */
export const CHAIN_TONE: Record<ChainState, string> = {
  unread: "t-idle",
  blocked: "t-bad",
  wait: "t-wait",
  checking: "t-wait",
  ready: "t-you",
  running: "t-live",
  done: "t-done",
};

/** What a ready check says when the pull request was merged before the check was ever read. */
const MERGED_UNREAD = "not read before the merge";

type Props = {
  chain: Chain;
  /** Whether the server holds a GitHub token, so the chain can read and merge. */
  canRun: boolean;
  /** Whether GitHub reports here, so the chain moves without a press. */
  hasWebhook: boolean;
  /** The server's clock when it drew the page. */
  now: number;
  /** What went wrong with a button press that loaded the page again, if anything. */
  problem?: string;
  /** The step that answers the search best, by its place in the chain. */
  found?: number;
  /** The same for a wait, by its place among the waits. */
  foundWait?: number;
};

/**
 * Where a step stands, in the owner's words. A step that was never read says
 * so: until GitHub is read, Backboard does not know whether its pull request
 * is open, ready or long merged. A step that waits names what it waits for.
 */
function standing(step: Step, chain: Chain, name: Namer): string {
  if (step.state === "waiting") return waitsFor(step);
  if (step.state !== "pending") return STATE[step.state] ?? step.state;
  if (step.checkedAt === null) return "Not read from GitHub yet";
  const byKey = new Map(chain.steps.map((other) => [other.key, other]));
  const before = step.after.flatMap((key) => {
    const other = byKey.get(key);
    return other && other.state !== "done" ? [name(other)] : [];
  });
  return before.length ? `Waits for ${before.join(", ")}` : STATE.pending;
}

/** A row's merge chain: its status, its graph, its buttons, and its steps with what GitHub says of each pull request. */
export function ChainSection({ chain, canRun, hasWebhook, now, problem, found, foundWait }: Props) {
  const name = namer(chain.steps);
  const { state, label, why, waits, done, total } = chainStatus(chain, name, now);
  const finished = state === "done";
  const started = chain.startedAt !== null;
  const unread = chain.steps.filter((step) => step.checkedAt === null).length;
  // When every step belongs to the same plan step, say it once for the chain, not on each step.
  const plans = new Set(chain.steps.map((step) => step.plan ?? ""));
  const onePlan = plans.size === 1 && !plans.has("") ? [...plans][0] : null;
  const facts = chain.steps.flatMap((step) => step.facts ?? []);
  const sum = (part: "additions" | "deletions") => facts.reduce((all, one) => all + one[part], 0);
  const read = chain.steps.flatMap((step) => step.checkedAt ?? []).sort().at(-1);
  const canWaive = canRun && !finished && heldByReviews(chain);
  const owed = canRun ? behind(chain) : null;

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
        <ChainButtons
          key={chain.rowId}
          row={chain.rowId}
          can={{
            start: canRun && !started && !finished,
            waive: canWaive,
            stop: canRun && started && !finished,
            check: canRun && (!finished || facts.length < total),
          }}
          notNow={state === "blocked" || waits.length > 0}
          finished={finished}
          problem={problem}
        />
      </div>

      <ChainGraph chain={chain} name={name} now={now} />

      {why.length > 0 && (
        <ul className={`why sm${state === "blocked" ? " bad" : state === "checking" || state === "wait" ? " wait" : ""}`}>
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
            {chain.waivedAt && <>, past the reviews</>}
          </span>
        )}
        {read && !finished && (
          <span>
            GitHub read <Ago iso={read} now={now} sentence />
          </span>
        )}
      </p>
      {owed && (
        <p className="sm">
          {owed.limit ? (
            <>GitHub has answered as many requests as it allows for now, so this may be behind since <LocalTime iso={owed.since} />.</>
          ) : (
            <>GitHub could not be read, so this may be behind since <LocalTime iso={owed.since} />.</>
          )}{" "}
          Backboard reads it again by itself at <LocalTime iso={owed.again} />.
        </p>
      )}
      {unread > 0 && !started && !owed && (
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
        {everyStep(chain).map((step) => isWait(step) ? <WaitItem key={step.key} wait={step} chain={chain} now={now} found={chain.waits[foundWait ?? -1] === step} /> : (
          <li key={step.key} className="step" id={stepId(step.key)}>
            {/* A step that is done folds to one line. Any other step is open, with what its pull request does and what it waits for. */}
            <details id={chain.steps[found ?? -1] === step ? FOUND_ID : undefined} open={step.state !== "done" || chain.steps[found ?? -1] === step}>
              <summary>
                <span className="car" aria-hidden="true" />
                <a className="mono" href={prUrl(step)} rel="noreferrer noopener" data-pull={prName(step)} aria-label={prName(step)}>{name(step)}</a>
                {step.state === "ready" && isWaitedFor(step, chain, now) ? (
                  <span className="chip t-idle">Ready after the wait</span>
                ) : (
                  <span className={`chip ${TONE[step.state] ?? "t-go"}`}>{standing(step, chain, name)}</span>
                )}
                {step.title && <span className="step-t" data-words>{step.title}</span>}
                {step.facts && <Size facts={step.facts} />}
              </summary>
              <div className="step-b">
                {/* What the pull request does, in its own words: the opening of its description. */}
                {step.summary && <p className="summary" data-words>{step.summary}</p>}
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
                      reviews={step.reviews}
                      extra={["open"]}
                      unread={step.mergeSha ? MERGED_UNREAD : "not read yet"}
                    />
                  </dd>
                  {step.needs.length > 0 && (
                    <>
                      <dt>Needs</dt>
                      <dd><Needs step={step} chain={chain} name={name} /></dd>
                    </>
                  )}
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
          reports in, until every step is done or you stop it.{waits.length > 0 && " A wait does not hold it: press it before the wait is over and it goes ahead."}
        </p>
      )}
      {canWaive && (
        <p className="mu sm">
          Skip reviews and merge goes ahead past the reviews as they stand now: the missing ones, a fix that was asked
          for, open threads. Every other check still has to pass, and what a reviewer finds after your press still stops it.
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

const WAIT_CHIP: Record<WaitState, { tone: string; word: string }> = {
  standing: { tone: "t-wait", word: "Hold off" },
  over: { tone: "t-done", word: "Over" },
  skipped: { tone: "t-idle", word: "Went ahead" },
};

/** A wait in the list of steps: until when, why, and how far each thing it is for has come. It folds once there is nothing to hold off for. */
function WaitItem({ wait, chain, now, found }: { wait: Wait; chain: Chain; now: number; found: boolean }) {
  const state = waitState(wait, chain, now);
  const { tone, word } = WAIT_CHIP[state];
  const parts = conditions(wait, now);
  // A time alone is said whole in the line above it.
  const more = parts.some((part) => part.kind !== "from");
  return (
    <li className="step" id={stepId(wait.key)}>
      <details id={found ? FOUND_ID : undefined} open={state === "standing" || found}>
        <summary className="wait-h">
          <span className="car" aria-hidden="true" />
          <Glyph mark="clock" />
          <b className={state === "standing" ? "till" : undefined}>
            Wait until <Until wait={wait} now={now} />
          </b>
          <span className={`chip ${tone}`}>{word}</span>
        </summary>
        <div className="step-b">
          <p className="summary" data-words>{wait.why}</p>
          {more && (
            <dl className="checks sm">
              <dt>Over when</dt>
              <dd>
                <ul className="marks each">
                  {parts.map((part) => (
                    <li key={part.kind} className={part.met ? "c-passed" : undefined}>
                      <Glyph mark={part.met ? "yes" : "empty"} />
                      <span>
                        <ConditionLine wait={wait} condition={part} />
                      </span>
                    </li>
                  ))}
                </ul>
              </dd>
            </dl>
          )}
        </div>
      </details>
    </li>
  );
}

function ConditionLine({ wait, condition: { kind, met } }: { wait: Wait; condition: Condition }) {
  if (kind === "from") return <>it is {met && "past "}<LocalTime iso={wait.from!} /></>;
  if (kind === "event") return <>{conditionWords(wait, kind)} <span className="mu">({met ? <>said <LocalTime iso={wait.eventAt!} /></> : "a thread says when"})</span></>;
  const { rowId, title, done, total } = wait.chain!;
  return (
    <>
      the merge chain of <ViewLink path={`/r/${encodeURIComponent(rowId)}`}>{title}</ViewLink> is done{" "}
      <span className="mu">({met ? <LocalTime iso={wait.chainDoneAt!} /> : total ? `${done} of ${total} now` : "it has none yet"})</span>
    </>
  );
}

const CHECK_MARK: Record<CheckState, Mark> = { met: "yes", waiting: "running", failed: "no" };
const CHECK_CLASS: Record<CheckState, string> = { met: "c-passed", waiting: "c-running", failed: "c-failed" };
const checkMark = ({ state, turn, waived }: Verdict): Mark => (turn ? "clock" : waived ? "skipped" : CHECK_MARK[state]);
const checkClass = ({ state, turn, waived }: Verdict) => (turn ? "c-later" : waived ? "c-skipped" : CHECK_CLASS[state]);

/** The checks of a step that cannot pass before another step is done: which, and why. It is what a red check there means, so it is written out. */
function Needs({ step, chain, name }: { step: Step; chain: Chain; name: Namer }) {
  return (
    <ul className="marks each">
      {step.needs.map((need, index) => {
        const other = chain.steps.find((one) => one.key === need.step);
        const done = other?.state === "done";
        return (
          <li key={index} className={done ? "c-passed" : undefined}>
            <Glyph mark={done ? "yes" : "clock"} />
            <span>
              <b>{need.check}</b> passes only once {other ? name(other) : need.step} is done{done && ", which it is"}.{" "}
              <span className="mu">{need.why}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

type ChecksProps = {
  step: Step;
  declared: string[];
  /** The reviews the step asks for, among its ready checks. null when nobody has said, left out where there is none to ask for. */
  reviews?: Step["reviews"];
  /** The built-in checks, shown when they had something to say. */
  extra: string[];
  unread: string;
};

/** The declared checks of one list with what each said last, plus the built-in ones that had something to say. */
function Checks({ step, declared, reviews, extra, unread }: ChecksProps) {
  const said = new Map(step.checks.map((verdict) => [verdict.check, verdict]));
  type Shown = { label: string; verdict?: Verdict; why?: string | null };
  const checks: Shown[] = [
    ...extra.flatMap((check) => (said.has(check) ? [{ label: said.get(check)!.label, verdict: said.get(check) }] : [])),
    ...declared.map((check) => ({ label: checkLabel(check), verdict: said.get(check) })),
  ];
  const asked: Shown[] = [
    ...(reviews ?? []).map((ask) => ({ label: reviewLabel(ask), verdict: said.get(reviewCheck(ask)), why: ask.why })),
    // A reviewer nobody asked for, who wants something fixed.
    ...(said.has("review") ? [{ label: said.get("review")!.label, verdict: said.get("review") }] : []),
  ];
  const shown = [...checks, ...asked];
  // That it needs no review is the thread's word, so the owner sees it said.
  const none = step.mergeSha !== null || reviews === undefined || reviews?.length ? null : reviews ? "No review asked for" : "The thread has not said which reviews it needs";
  if (shown.length === 0 && !none) return <span className="mu">nothing more</span>;
  // A pull request merged before Backboard ever read it: what its checks said then is not known, and saying
  // so once is enough.
  if (step.mergeSha && shown.every(({ verdict }) => !verdict) && unread === MERGED_UNREAD) {
    return <span className="mu">merged before Backboard read it</span>;
  }
  const item = ({ label, verdict, why }: Shown, index: number) => (
    <li key={index} className={verdict && checkClass(verdict)}>
      <Glyph mark={verdict ? checkMark(verdict) : "empty"} />
      <span>
        {label}: {!verdict ? <span className="mu">{unread}</span> : verdict.state === "met" ? verdict.note : <b>{verdict.note}</b>}
        {why && <span className="mu">. {why}</span>}
      </span>
    </li>
  );
  return (
    <>
      {checks.length > 0 && <ul className="marks">{checks.map(item)}</ul>}
      {/* Who can give a review and why it is needed takes a line of its own. */}
      {(asked.length > 0 || none) && (
        <ul className="marks each">
          {none && (
            <li className="c-skipped">
              <Glyph mark="skipped" />
              {none}
            </li>
          )}
          {asked.map(item)}
        </ul>
      )}
    </>
  );
}
