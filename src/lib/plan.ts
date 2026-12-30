import { readAsk, type Ask } from "./asks";
import { FENCE, HEADING, ITEM, planLines, TABLE_ROW, TASK } from "./doc";
import { docOf } from "./front-matter";

/**
 * The steps of a doc's plan, and the one way the owner changes them from the screen: he ticks a
 * step or takes its tick off, and may write a note under it. Both are edits of the markdown.
 *
 * What is on the owner is read from here: it is every open step whose words say that it is his
 * (asks.ts). So a thread writes it once, in the plan, and a tick there takes it off him.
 */

export type PlanStep = {
  /** Finds the step again after the doc has changed around it: its words, and which of the steps with those words it is. */
  key: string;
  done: boolean;
  /** Its words, on one line, as markdown. */
  text: string;
  /** What it asks of the owner. A `kind` of null says that it is not his. */
  ask: Ask;
  /** What is written under it, as markdown: details, and the owner's notes. */
  under: string;
};

/** A step, and where it is: from its line to the last line under it, counted from 0. */
type Placed = PlanStep & { at: number; end: number; indent: number };

const indentOf = (line: string) => line.length - line.trimStart().length;

function placed(lines: string[]): Placed[] {
  const plan = planLines(lines);
  if (!plan) return [];
  const steps: Omit<Placed, "key">[] = [];
  for (let at = plan.from; at < plan.to; at += 1) {
    const task = plan.code[at] ? null : TASK.exec(lines[at]);
    if (!task) continue;
    const marker = ITEM.exec(lines[at])![0].length; // how far in the lines under the step stand
    const more = (index: number) => {
      const line = lines[index];
      return !plan.code[index] && line.trim() !== "" && ![ITEM, HEADING, FENCE, TABLE_ROW].some((other) => other.test(line));
    };
    let words = at + 1;
    while (words < plan.to && more(words)) words += 1;
    let end = words;
    for (let index = words; index < plan.to; index += 1) {
      if (lines[index].trim() === "") continue;
      if (indentOf(lines[index]) < marker) break;
      end = index + 1;
    }
    const text = [lines[at].slice(task[0].length), ...lines.slice(at + 1, words)].map((line) => line.trim()).join(" ").trim();
    const under = lines.slice(words, end).map((line) => line.slice(Math.min(marker, indentOf(line)))).join("\n").trim();
    steps.push({ done: task[1] !== " ", text, ask: readAsk(text), under, at, end: end - 1, indent: marker });
  }
  return steps.map((step, index) => ({ ...step, key: `${steps.slice(0, index).filter((other) => other.text === step.text).length} ${step.text}` }));
}

/** The steps of the plan in a row's file, in order. */
export const planSteps = (file: string): PlanStep[] => placed(docOf(file).split("\n")).map(({ key, done, text, ask, under }) => ({ key, done, text, ask, under }));

/** Whether a step is the owner's to do. */
export const isHis = (step: Pick<PlanStep, "ask">): boolean => step.ask.kind !== null;

/** What a row's file has on the owner: his steps that are open. */
export type HisStep = Pick<PlanStep, "key" | "text" | "under">;
export const hisSteps = (file: string): HisStep[] => planSteps(file).flatMap((step) => (isHis(step) && !step.done ? [{ key: step.key, text: step.text, under: step.under }] : []));

/** What the owner did with one of his steps on the screen. */
export type StepChange = { key: string; done: boolean; note: string };

/**
 * Makes the owner's changes in a doc. Each step is found by its words, in the doc as it is now. A
 * change to a step that is not there any more, or is no longer his, is not made and comes back in
 * `missed`. `signed` stands before each note, so that a reader knows whose words it is.
 */
export function changeSteps(text: string, changes: StepChange[], signed: string): { text: string; missed: StepChange[]; ticked: boolean; unticked: boolean; changed: boolean } {
  const lines = text.split("\n");
  const steps = placed(lines).filter(isHis);
  const found = changes.flatMap((change) => {
    const step = steps.find((one) => one.key === change.key);
    return step ? [{ step, change }] : [];
  });
  // From the last to the first, so that a note does not move the steps still to be changed.
  for (const { step, change } of found.toSorted((a, b) => b.step.at - a.step.at)) {
    const words = change.note.replace(/\s+/g, " ").trim();
    const note = `- **${signed}:** ${words}`;
    // A save that got no answer is sent again, and may have been made the first time.
    if (words && !step.under.split("\n").includes(note)) lines.splice(step.end + 1, 0, " ".repeat(step.indent) + note);
    lines[step.at] = lines[step.at].replace(/\[[ xX]\]/, change.done ? "[x]" : "[ ]");
  }
  const next = lines.join("\n");
  return {
    text: next,
    missed: changes.filter((change) => !found.some((one) => one.change === change)),
    ticked: found.some(({ step, change }) => change.done && !step.done),
    unticked: found.some(({ step, change }) => !change.done && step.done),
    changed: next !== text,
  };
}
