import { readAsk, type AskKind } from "@/lib/asks";
import type { HisStep as Step } from "@/lib/plan";
import type { Repos } from "@/lib/pull-names";

import { Markdown } from "./markdown";
import { StepBox } from "./saving";

const KIND: Record<AskKind, string> = { press: "Press", decide: "Decide", try: "Try" };

type Props = {
  row: string;
  step: Step;
  done?: boolean;
  repos: Repos;
  /** In the list of what is on him. There the heading of its part says what it asks. */
  small?: boolean;
  /** The step is only shown: nothing can be done with it. */
  still?: boolean;
};

/**
 * A step of a plan that is the owner's, as the plan has it: its words, and what is written under it.
 * The open row and the list of what is on him both draw it with this.
 */
export function HisStep({ row, step, done = false, repos, small = false, still = false }: Props) {
  const { kind, words } = readAsk(step.text);
  if (kind === null) return null;
  const drawn = (
    <>
      <div className="his-w">
        {!small && <b className="kind">{KIND[kind]}</b>} <Markdown repos={repos}>{words}</Markdown>
      </div>
      {step.under && <Markdown repos={repos}>{step.under}</Markdown>}
    </>
  );
  if (still) return <Said small={small}>{drawn}</Said>;
  return (
    <StepBox row={row} step={step.key} done={done} under={step.under} kind={kind} about={words} small={small}>
      {drawn}
    </StepBox>
  );
}

/** Something on him that has no box to tick, such as a merge chain that is ready to start. */
export function Said({ small = false, children }: { small?: boolean; children: React.ReactNode }) {
  return (
    <li className={`his${small ? " small" : ""}`}>
      <span className="his-m" aria-hidden="true">
        •
      </span>
      <div className="his-c">{children}</div>
    </li>
  );
}
