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
  /**
   * Finds the step again after the doc has changed around it: its words, and which of the steps with
   * those words it is, out of how many. When one of them has gone, nobody can say which one is left.
   */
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

/** How far in a text ends that starts at the edge. A tab goes on to the next fourth column, as in markdown. */
const width = (text: string) => [...text].reduce((at, char) => at + (char === "\t" ? 4 - (at % 4) : 1), 0);
const spaceOf = (line: string) => /^\s*/.exec(line)![0];
const indentOf = (line: string) => width(spaceOf(line));
/** A line moved out by so many columns. */
const movedOut = (line: string, by: number) => (line.trim() === "" ? "" : " ".repeat(Math.max(0, indentOf(line) - by)) + line.trimStart());

/** Plain words. Right under an item or its words they go on with it, also at the left edge. */
const isText = (line: string) => line.trim() !== "" && ![ITEM, HEADING, FENCE, TABLE_ROW].some((other) => other.test(line));

function placed(lines: string[]): Placed[] {
  const plan = planLines(lines);
  if (!plan) return [];
  const steps: Omit<Placed, "key">[] = [];
  for (let at = plan.from; at < plan.to; at += 1) {
    const task = plan.code[at] ? null : TASK.exec(lines[at]);
    if (!task) continue;
    const marker = width(ITEM.exec(lines[at])![0]); // how far in the lines under the step stand
    const more = (index: number) => !plan.code[index] && isText(lines[index]);
    const goesOn = (index: number) => more(index) && !plan.code[index - 1] && (ITEM.test(lines[index - 1]) || more(index - 1));
    let words = at + 1;
    while (words < plan.to && more(words)) words += 1;
    let end = words;
    for (let index = words; index < plan.to; index += 1) {
      if (lines[index].trim() === "") continue;
      if (indentOf(lines[index]) < marker && !goesOn(index)) break;
      end = index + 1;
    }
    const text = [lines[at].slice(task[0].length), ...lines.slice(at + 1, words)].map((line) => line.trim()).join(" ").trim();
    const details = lines.slice(words, end);
    const edge = Math.min(...details.filter((line) => line.trim() !== "").map(indentOf).filter((indent) => indent >= marker));
    const under = details.map((line) => movedOut(line, edge)).join("\n").replace(/^\n+/, "").trimEnd();
    steps.push({ done: task[1] !== " ", text, ask: readAsk(text), under, at, end: end - 1, indent: marker });
  }
  return steps.map((step) => {
    const all = steps.filter((other) => other.text === step.text);
    return { ...step, key: `${all.indexOf(step)}${all.length > 1 ? `/${all.length}` : ""} ${step.text}` };
  });
}

/** The steps of the plan in a row's file, in order. */
export const planSteps = (file: string): PlanStep[] => placed(docOf(file).split("\n")).map(({ key, done, text, ask, under }) => ({ key, done, text, ask, under }));

/** Whether a step is the owner's to do. */
export const isHis = (step: Pick<PlanStep, "ask">): boolean => step.ask.kind !== null;

/** What a row's file has on the owner: his steps that are open. */
export type HisStep = Pick<PlanStep, "key" | "text" | "under">;
export const hisSteps = (file: string): HisStep[] => planSteps(file).flatMap((step) => (isHis(step) && !step.done ? [{ key: step.key, text: step.text, under: step.under }] : []));

/** What the owner did with one of his steps on the screen. */
export type StepChange = {
  key: string;
  done: boolean;
  note: string;
  /** What stood under the step when he changed it. Left out by who knows already that the row is as he saw it. */
  seen?: string;
};

const noteOf = (signed: string, words = "") => `- **${signed}:** ${words}`;

/** What a thread says under a step: its words, without the notes that are signed so and without which boxes in it are ticked. */
const told = (under: string, signed: string) =>
  under
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(noteOf(signed)))
    .map((line) => line.replace(TASK, ""))
    .join("\n");

/**
 * Makes the owner's changes in a doc. Each step is found by its words, in the doc as it is now. A
 * change is not made and comes back in `missed` when the step is not there any more, is no longer
 * his, or says something else under it than he saw. `signed` stands before each note, so that a
 * reader knows whose words it is.
 */
export function changeSteps(text: string, changes: StepChange[], signed: string): { text: string; missed: StepChange[]; ticked: boolean; unticked: boolean; changed: boolean } {
  const lines = text.split("\n");
  const steps = placed(lines).filter(isHis);
  const found = changes.flatMap((change) => {
    const step = steps.find((one) => one.key === change.key);
    if (!step) return [];
    // A note he has just saved is no news to him, also when the answer to that Save got lost.
    const same = change.seen === undefined || told(change.seen, signed) === told(step.under, signed);
    return same ? [{ step, change }] : [];
  });
  for (const { step, change } of found) lines[step.at] = lines[step.at].replace(/\[[ xX]\]/, change.done ? "[x]" : "[ ]");
  // From the last line to the first, so that a note does not move the place of one still to come. A step and one
  // inside it can end on the same line: then the inner one's note goes in last, and so stands first, right under it.
  for (const { step, change } of found.toSorted((a, b) => b.step.end - a.step.end || a.step.at - b.step.at)) {
    const words = change.note.replace(/\s+/g, " ").trim();
    const note = noteOf(signed, words);
    // A save that got no answer is sent again, and may have been made the first time.
    if (!words || step.under.split("\n").includes(note)) continue;
    // Words that stand right under the step without being its own would become the note's.
    const apart = isText(lines[step.end + 1] ?? "") ? [""] : [];
    lines.splice(step.end + 1, 0, " ".repeat(step.indent) + note, ...apart);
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
