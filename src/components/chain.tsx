import { checkLabel, type Verdict } from "@/lib/checks";
import { prName, prUrl, type Chain, type Step, type StepState } from "@/lib/chain";

import { LocalTime } from "./local-time";

const STATE: Record<StepState, string> = {
  pending: "Waits for the steps before it",
  waiting: "Waiting",
  blocked: "Blocked",
  ready: "Ready to merge",
  merging: "Merging",
  merged: "Merged, not done yet",
  done: "Done",
  failed: "Failed",
};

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
};

/** A row's merge chain: its steps, where each stands, and the three buttons. */
export function ChainSection({ chain, canRun, hasWebhook, problem }: Props) {
  const total = chain.steps.length;
  const done = chain.steps.filter((step) => step.state === "done").length;
  const finished = done === total;
  const started = chain.startedAt !== null;

  return (
    <section className="sec">
      <h3>Merge chain</h3>
      {problem && PROBLEMS[problem] && <p role="alert">{PROBLEMS[problem]}</p>}
      <p>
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
      </p>

      <ol className="chain">
        {chain.steps.map((step) => (
          <li key={step.key}>
            <div>
              <a href={prUrl(step)} rel="noreferrer noopener">{prName(step)}</a>{" "}
              <b>{STATE[step.state] ?? step.state}</b>
            </div>
            <dl className="checks sm">
              <dt>Step</dt>
              <dd>
                {step.key}
                {step.after.length > 0 && <>, after {step.after.join(", ")}</>}
                {step.method !== "merge" && <>, {step.method} merge</>}
              </dd>
              <dt>Ready when</dt>
              <dd>
                <Checks
                  step={step}
                  declared={step.ready}
                  extra={["after", "open"]}
                  unread={step.mergeSha ? "not read before the merge" : "not read yet"}
                />
              </dd>
              <dt>Done when</dt>
              <dd><Checks step={step} declared={step.done} extra={["merged"]} unread="not read yet" /></dd>
            </dl>
          </li>
        ))}
      </ol>

      {canRun ? (
        <form className="acts" method="post" action="/api/chain">
          <input type="hidden" name="row" value={chain.rowId} />
          {!started && !finished && (
            <button type="submit" name="do" value="start">Merge chain</button>
          )}
          {started && !finished && (
            <button type="submit" name="do" value="stop">Stop</button>
          )}
          {!finished && (
            <button type="submit" name="do" value="check">Check again</button>
          )}
        </form>
      ) : (
        <p className="sm">The chain cannot read GitHub or merge until BACKBOARD_GITHUB_TOKEN is set on the server.</p>
      )}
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
