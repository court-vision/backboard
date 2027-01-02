import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";

import { advance, checkSteps, declareChain, MAX_PLAN, MAX_STEPS, prName, readChain, readChains, type Chain, type Step, type StepInput } from "./chain";
import { chainStatus } from "./chain-status";
import { refuse } from "./connector-auth";
import { ConfigError, type Db } from "./db";
import { docsByRow, editDesignDoc, listDesignDocs, readDesignDoc, type DesignDoc, type DesignDocRead } from "./design-docs";
import { lineDiff } from "./diff";
import { fieldsOf } from "./front-matter";
import { githubFromEnv, type GitHub } from "./github";
import { baseUrl } from "./github-oauth";
import { IMAGE_KINDS, imagePath, MAX_IMAGE_MB } from "./images";
import { MAX_NEEDS, sameCheck } from "./needs";
import { countOnYou } from "./on-you";
import { newPass, PASS_MINUTES } from "./pass";
import { isHis, planSteps } from "./plan";
import { shownReports } from "./reports";
import { MAX_REVIEWERS, MAX_REVIEWS, reviewCheck, reviewLabel } from "./reviews";
import { countFound, excerpt, parseQuery, type Query, type Result } from "./search";
import { search } from "./search-text";
import { isDone } from "./sections";
import { ANSWERED, docAt, editFile, listRows, ownerSaves, readRow, saysOnYou, writeFile, type Doc, type Saved, type TreeRow } from "./store";
import { UserError } from "./user-error";
import { docPath, MAX_QUERY } from "./view";
import { everyStep, isWait, MAX_EVENT, MAX_WHY, untilWords, waitState, type Wait } from "./waits";

/**
 * What Claude gets: eight calls and the text below. Backboard checks nothing a
 * thread writes but the fields of a row, so this text is the only thing that
 * keeps the rows in shape. Change it with care: every thread that has the
 * connector reads it when its session starts, and it reads no more than about
 * the first 4,000 characters. What a thread cannot do without stands in those.
 */
export const INSTRUCTIONS = `Backboard is where this project's work is organized. It keeps rows and shows them to the owner on one screen. It does not check what you write, so keep it true.

A row is one piece of work, and it is one markdown file. The file opens with the row's fields, and its doc is under them:
---
title: Fix the export button
status: In progress
waiting_on:
thread: https://claude.ai/code/...
parent: web-app
---

## Plan
- [x] Find out why nothing happens
- [ ] Open the pull request
- [ ] Try: the export on your phone

Everything about the row is in its file, so there is one way to change any of it: edit replaces one exact piece of the file, and write replaces the whole of it. Each change is kept as a version. Only the merge chain, further down, has a call of its own.

Before you work
- Call tree and find your row. If there is none, make it with write. Its parent is the row the work belongs to.
- Call search for what titles do not say: where something was decided, a rule, a pull request. Do that before you ask the owner what may be settled, and before you make a row.
- Call read on your row. You get its file and those of the rows above it. They hold the plan and the rules you work under. If your work has to depart from one, tell the owner and write down what they decide.

Keep your row true
- status: a word or two, changed whenever it changes: Not started, In progress, Waiting, In review, On you, Later, Done, or another that fits. Done and Later, written exactly so, close the row away on the screen. So use Done only when nothing is left, on the owner either, and Later only for work nobody is on.
- waiting_on: while you wait, what for and until when.
- thread: the link to your thread. archived: true takes a row off the list.
- "## Plan" is a checklist of all that is left to do, one step a line: "- [ ] step", and "- [x] step" once it is done.
- What the owner has to do is a step of the plan too, and the word it starts with says that it is theirs. "Press: " is for what only they can do and work waits for. "Decide: " is for a question that needs an answer. "Try: " is for something to look at or an optional chore, which no work waits for. The screen's "On you" list is these steps, the open ones, of all rows. So write each so that it can be acted on without your thread, with its options and links in lines indented under it, and write it nowhere else. Work of yours that hangs on an answer is a step of its own from the start ("- [ ] Build it, or close the row if the answer is no"): without it, the row closes on the answer. A merge chain that is ready to start is in that list by itself: write no step for it.

What the owner does on the screen
The owner ticks their steps, with a note or without, and saves. That changes the same file: the step is ticked, and the note is under it, signed. read shows you what they saved, as a diff. A note is their answer, so go by it, and do not ask again for what they ticked.
- With the last open step ticked, the row becomes Done by itself, unless its merge chain or a row under it is not done. If steps of yours are left and the status said On you, it becomes Answered: go on with them, and set your own status.
- The owner can also mark a row Done whatever is left. Leave it so, unless they have since asked for more in a thread.
Nothing tells you when they save. Read your row when you come back to it, and go by what it says now.

The rest of the doc
Under the plan the doc is free text: rules the owner set (with their own words and the date), lessons, design notes, open questions. Write what the next thread needs in order to work without asking again, not a log of status updates.

Design docs
What is long and read only when needed goes in a design doc beside the row's file, from the start: a design, a spec, a report, review notes. read names a row's docs, each with what it is. Read those your work needs (read with doc), and call doc to make, change or fetch one as a file. Nothing in it is on the owner: what you ask of them stays in the row's plan.

Diagrams
A fenced code block marked d2 is drawn on the screen as a diagram, from the D2 language (https://d2lang.com). Draw one where a picture says it faster than prose: how services connect, the steps of a flow, what waits on what, how a design changes what runs now.
- The screen gives every diagram its own look, light and dark, so leave colors, themes and fonts out. It is a picture: links, tooltips and icons do not show.
- Keep it readable at the width of a doc: a dozen or so shapes, labels in the owner's words rather than names from the code, and "direction: down" for a long chain.
- write and edit say whether each diagram drew. One that did not is shown as its source with D2's error, so fix it with edit. read returns a diagram as its source.

Images
A doc can show an image: a screenshot of what you built, the mocks the owner picks from, a chart, a GIF of something that moves. Call image and it says how: your shell sends the file, and the answer is the line to put in the doc.
- Add one where the owner has to see something to judge it, or where the next thread has to. Crop it to what matters, and say what it shows in the words between the brackets: that is what search finds and what a thread reads.
- Images in one paragraph stand side by side where there is room. A tall or a wide one is shown smaller, and a click opens it whole.
- A path on your own machine does not show. write and edit say when an image in the doc does not.
- read returns an image as its line in the doc. To see it, call image and fetch it.

The merge chain
When the work ends in pull requests, declare them with chain instead of listing them in the doc. A chain is a small graph of steps, and each step is one pull request with:
- after: the steps that must be done before this one is merged. Steps that do not wait for each other may merge in any order.
- ready: the checks that must pass before the merge. "ci" (every check on the head commit passed; a commit nothing has reported on keeps waiting, so leave "ci" out for a repository that runs no checks), "threads" (no review thread is left open, and no review bot is still at work on the pull request).
- reviews: the reviews the pull request needs before the merge. Say it on every pull request, with an empty list for one that needs none. See below.
- needs: the checks of this pull request that cannot pass before another step is done, each with the step it needs and why. See below.
- done: the checks that must pass after the merge for the step to count as done. "deployed" (every deployment GitHub records for the merge commit succeeded) or "deployed:<environment>". Give an empty list for a repository where a merge deploys nothing.
- plan: the plan step the pull request belongs to, in the words of that step of the row's plan, so the owner sees which step the merge finishes. Give it on every step of a row that has a plan.
Which reviews a pull request needs follows from the owner's rules, in the project's own instructions or in the docs above your row. Never leave one that is still missing to be known, in chat or in the doc: declare it in reviews, where each entry is one review that has to be there.
- any_of: who can give it. One of them is enough, so two reviews that are both needed are two entries. A name is the reviewer's login on GitHub, a person's or a bot's. For a reviewer with no login of its own it is the heading its reviews open with.
- why: why this pull request needs it, in a sentence for the owner. Leave it out when there is nothing to say.
A submitted review counts, and so does a bot that read the pull request and had nothing to say: its thumb up, or its own check run that passed. A comment is no review, and neither is a check run that was skipped or ran into a limit. Do not name a bot on a repository where it only writes summaries: its check passes there too. A review stays good when commits come after it, and the screen says how many did, so ask for another one when they change much. Any reviewer who asks for changes holds the step until the same one is content, named in reviews or not. The owner can go ahead past the reviews with a button of his own.
A reviewer that has to post under somebody else's login signs its review: it submits a review, not a comment, whose first line is a heading with the reviewer's name and nothing else, and whose next line is "**Verdict:** clear" or "**Verdict:** fix first". The newest one under a heading is the one that stands. Backboard counts it only from a login that can write to the repository.
A check can be red for a reason that another step of the chain takes away: a contract that is compared with a registry another step brings it to, say. First see whether that has to be so, since a check that can be green before the merge says more than one that cannot. Where it has to, never leave it to be known, in chat or in the doc: declare it in needs, on the step whose check it is.
- check: its name, as GitHub shows it on the pull request. step: the key of the step that has to be done first. This step comes after it.
- why: why it cannot pass before, in a sentence for the owner.
Until that step is done the screen says that the check waits for it, not that it failed, and the chain can be started. Once it is done, Backboard has GitHub run the check again, so do not do that yourself. A red check that no need names holds its step as ever, and so does one that is red again after that.
A step can also be a wait: something the owner should hold off for before he merges the steps after it, and why. Declare one whenever a chain could merge today and should not yet, and say it there, not only in the plan or in chat. Do not put off declaring the chain instead. A wait has a key, which the steps after it name in after, and:
- from: the earliest time, with its zone. chain: another row whose merge chain has to be done first. event: something that has to happen first and that no time or chain says. Give one of them, or more when all have to be so.
- why: the reason, in a sentence or two for the owner.
The screen tells him to wait until then, and stops when it is over. Backboard sees by itself when a time has come and when the other chain is done. The screen also draws every chain on one graph, with a line for each wait that names another row's chain, so when a chain goes after another row's, say it with chain and not in the words of an event. An event is over when you say so: declare the chain again with happened set to true on that wait. A wait holds nothing: the owner can start the chain past it, and a started chain does not stop at one. Where merging too early would break something, say that in why.
Backboard reads everything else about a pull request from GitHub, when you declare the chain and whenever GitHub reports; you do not write a pull request's state or what it does anywhere in Backboard. A pull request that is already merged shows as merged. The owner starts the chain from the screen. The screen says by itself which chains are ready for that. From the start on Backboard merges each step when the steps before it are done and its ready checks pass, and it stops at a step that fails, or whose deploy goes silent, and puts that on the owner by itself. While GitHub cannot be read, because its limit on requests is used up for one, a step says since when it may be behind and when it is read again. That happens by itself, so do not ask the owner to press Check again for it. Declare the whole chain again when the pull requests or their order change: that stops a running chain until the owner starts it again. Do not merge a pull request of a started chain yourself.

The opening of a pull request's description
Under each step the screen shows what the pull request does, and that is the first paragraph of its description on GitHub. The owner reads that paragraph instead of opening the pull request, so open every description with a blurb written for them:
- Say what the pull request does and why the owner should care: what is different for them, or for someone using the product, once it is merged.
- Write it as plain prose, in one paragraph. No file paths, no names of functions, tables or settings, no lists and no code: those belong further down the description.
- Keep it short and clear. A sentence or two is usual. Go longer when a shorter one would leave out something the owner needs to know. It is still a summary, not the write-up.
- A heading above the paragraph is fine. When the pull request changes, change the paragraph: the screen follows the description.

Where to write
- Write to your own row and to its parent. When your work changes the parent's plan (a step done, a new step needed), edit the parent.
- A rule or decision from the owner that reaches beyond your row goes in the doc of the highest row it applies to, so that every thread under that row reads it.
- Put a design doc on the row whose work it is for, and name it in the row's file where a thread should read it: [the design](${docPath("<id>")}). When something newer replaces it, say so in its about line, or take it off the list with archived: true.
- Use edit for a change of a few lines, and for a field: "status: In progress" becomes "status: In review". Use write for a new row, or to replace a whole file. Nothing is deleted, and earlier versions are kept.`;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] });
const failed = (value: string): ToolResult => ({ content: [{ type: "text", text: value }], isError: true });

/** Runs a call and turns the caller's mistakes into an answer they can read and act on. */
async function answer(name: string, run: () => Promise<string>): Promise<ToolResult> {
  try {
    return text(await run());
  } catch (error) {
    if (error instanceof UserError) return failed(error.message);
    if (error instanceof ConfigError) return failed(`Backboard is not set up: ${error.message}`);
    console.error(`backboard connector: ${name} failed`, error);
    return failed(`Backboard failed on its own side during ${name}, and nothing was changed. Try again; if it keeps failing, tell the owner.`);
  }
}

function plan(row: { planDone: number; planTotal: number }): string | null {
  return row.planTotal > 0 ? `plan ${row.planDone} of ${row.planTotal}` : null;
}

/** Where a chain stands, for a row's line in the tree: "chain 1 of 3, running". */
function chainFact(chain: Chain): string {
  const { state, label, waits, done, total } = chainStatus(chain, prName);
  const until = waits.map((wait) => `wait until ${untilWords(wait, Date.now())}`);
  const said = [...(state === "done" || state === "wait" ? [] : [label.toLowerCase()]), ...until];
  return [`chain ${done} of ${total}`, ...said].join(", ");
}

function treeLine(row: TreeRow, baseDepth: number, chains?: Map<string, Chain>): string {
  const chain = chains?.get(row.id);
  const onOwner = countOnYou(row, chain, Date.now());
  const facts = [
    row.status + (row.waitingOn ? ` (${row.waitingOn})` : ""),
    plan(row),
    chain ? chainFact(chain) : null,
    onOwner ? `${onOwner} on the owner` : null,
    `v${row.version}`,
    row.archived ? "archived" : null,
  ].filter(Boolean);
  return `${"  ".repeat(row.depth - baseDepth)}- ${row.id}: ${row.title} [${facts.join("; ")}]`;
}

function fileBlock(row: string, doc: Doc): string {
  return `<file row="${row}" version="${doc.version}" saved="${doc.writtenAt}"${savedBy(doc.writtenBy)}>\n${doc.body.trimEnd()}\n</file>`;
}

const savedBy = (by: string | null) => (by ? ` by="${by.replaceAll('"', "'")}"` : "");

function designDocBlock({ doc, shown }: DesignDocRead): string {
  return `<doc id="${doc.id}" version="${shown.version}" saved="${shown.writtenAt}"${savedBy(shown.writtenBy)}>\n${shown.body.trimEnd()}\n</doc>`;
}

/** What a call is about: a row, or a design doc. */
function target({ row, doc }: { row?: string; doc?: string }): { row: string; design: undefined } | { row: undefined; design: string } {
  if (row !== undefined && doc === undefined) return { row, design: undefined };
  if (doc !== undefined && row === undefined) return { row: undefined, design: doc };
  throw new UserError("Say what it is about, with one of the two: row, the id of a row, or doc, the id of a design doc.");
}

async function designDocRead(db: Db, id: string, version?: number): Promise<string> {
  const read = await readDesignDoc(db, id, version);
  const { doc, shown } = read;
  return [
    shown.version === doc.version ? `A design doc of the row "${doc.rowId}":` : `This doc as it was at version ${shown.version} (the newest is ${doc.version}):`,
    designDocBlock(read),
    `To change it, use edit with doc for a few lines, or call doc for the file.${doc.archived ? " It is archived: no list shows it." : ""}`,
  ].join("\n\n");
}

/** The design docs of a row, named and not read. */
function docList(docs: DesignDoc[]): string {
  return docs.map((doc) => `- ${doc.id}: ${doc.title} [v${doc.version}, ${doc.updatedAt.slice(0, 10)}] ${doc.about}`).join("\n");
}

// How many of the owner's saves a read shows. A thread that comes back to its row is behind by a few.
const SAVES_SHOWN = 5;
const MAX_DIFF_LINES = 60;

type OwnerSave = Awaited<ReturnType<typeof ownerSaves>>[number];

/** One save of the owner's, as what it changed in the file. */
function saveBlock({ version, at, before, after, undo }: OwnerSave): string {
  const lines = lineDiff(before.trimEnd(), after.trimEnd());
  const more = lines.length - MAX_DIFF_LINES;
  return [`Version ${version}, ${at}${undo ? ", taking back the save before it" : ""}:`, "```diff", ...lines.slice(0, MAX_DIFF_LINES), ...(more > 0 ? [`... and ${more} more lines`] : []), "```"].join("\n");
}

// A pull request that was read always has a title, so a step with a title and no summary is one
// whose description gave none.
const NO_SUMMARY = "none: the description has no opening paragraph";

/** A chain as a thread reads it: where it stands, then each step with what it waits for. */
function chainBlock(chain: Chain | null): string {
  if (!chain) return "merge chain: none";
  const done = chain.steps.filter((step) => step.state === "done").length;
  const head =
    done === chain.steps.length
      ? `merge chain: finished, all ${done} steps done`
      : chain.startedAt
        ? `merge chain: running since ${chain.startedAt}${chain.startedBy ? `, started by ${chain.startedBy}` : ""}${chain.waivedAt ? `, who went ahead past the reviews as they stood ${chain.waivedAt}` : ""} (${done} of ${chain.steps.length} done)`
        : `merge chain: not started (${done} of ${chain.steps.length} done). The owner starts it from the screen.`;
  const lines = everyStep(chain).flatMap((step, index) => (isWait(step) ? waitLines(step, index + 1, chain) : [
    `  ${index + 1}. ${step.key}: ${prName(step)}${afterWords([...step.after, ...step.waits])} [${step.state}]${step.note ? ` ${step.note}` : ""}`,
    ...(step.title ? [`     title: ${step.title}`] : []),
    `     summary: ${step.summary ?? (step.title ? NO_SUMMARY : "not read from GitHub yet")}`,
    `     plan: ${step.plan ?? "not said"}`,
    ...reviewLines(step),
    ...step.needs.map((need) => `     needs: the check "${need.check}" needs ${need.step} (${need.why})`),
    `     ready: ${step.ready.join(", ") || "nothing"}; done: ${step.done.join(", ") || "nothing"}${step.method === "merge" ? "" : `; ${step.method} merge`}${step.checkedAt ? `; read from GitHub ${step.checkedAt}` : "; not read from GitHub yet"}`,
    ...(step.unread && step.state !== "done"
      ? [`     may be behind: GitHub could not be read since ${step.unread.since}${step.unread.limit ? ", because its limit on requests is used up" : ""}. Backboard reads it again by itself at ${step.unread.again}`]
      : []),
  ]));
  return [head, ...lines].join("\n");
}

/** The reviews a step asks for, each with where it stands. */
function reviewLines({ reviews, checks }: Step): string[] {
  if (reviews === null) return ["     reviews: not said"];
  if (reviews.length === 0) return ["     reviews: none needed"];
  return reviews.map((ask) => {
    const verdict = checks.find((one) => one.check === reviewCheck(ask));
    return `     needs: ${reviewLabel(ask).replace("Review", "a review")} [${verdict ? `${verdict.state}: ${verdict.note}` : "not read"}]${ask.why ? ` (${ask.why})` : ""}`;
  });
}

/**
 * Holds a thread to saying which reviews each pull request needs. Said or not
 * is what the owner cannot see: a chain that asks for no review looks the same
 * as one whose thread forgot. A step that is merged already needs none.
 */
async function reviewsSaid(db: Db, row: string, steps: StepInput[]): Promise<void> {
  const merged = (await readChain(db, row))?.steps.filter((step) => step.mergeSha !== null).map((step) => prName(step).toLowerCase()) ?? [];
  const silent = checkSteps(steps).flatMap((step) => ("wait" in step || step.reviews !== null || merged.includes(prName(step).toLowerCase()) ? [] : [step.key]));
  if (silent.length === 0) return;
  throw new UserError(
    `Nothing was changed: say in reviews which reviews each pull request needs before the merge. It is missing on ${silent.join(", ")}. It is a list, such as [{ "any_of": ["a-login", "another-login"], "why": "..." }]: every entry is one review that has to be there, and one of its names is enough to give it. Give an empty list where none is needed. If your tool does not show the field, your session read the tool before it had one: send it all the same.`,
  );
}

/** The reviews a pull request still misses, beside who did review it: a name that is misspelled shows that way. */
function missingReviews(step: Step): string[] {
  const missing = (step.reviews ?? []).filter((ask) => step.checks.some((verdict) => verdict.check === reviewCheck(ask) && verdict.state === "waiting"));
  if (missing.length === 0) return [];
  const by = (step.facts?.reviewers ?? []).filter((one) => one.said !== "asked" && one.said !== "reviewing").map((one) => `"${one.login}"`);
  return [`${step.key} still misses: ${missing.map(reviewLabel).join("; ")}. ${by.length ? `So far it was reviewed by ${by.join(", ")}` : "Nobody has reviewed it so far"}.`];
}

/** What a step says a check needs, where its pull request has no check of that name: a slip of the pen would show only once the check is red. */
function unknownChecks(step: Step): string[] {
  const names = [...new Set((step.facts?.ci ?? []).map((check) => check.name))];
  if (step.state === "done" || names.length === 0) return [];
  const missing = step.needs.filter((need) => !names.some((name) => sameCheck(name, need.check)));
  return missing.map((need) => `${step.key} says what the check "${need.check}" needs, and ${prName(step)} has no check of that name now. It has: ${names.join(", ")}.`);
}

const afterWords = (keys: string[]) => (keys.length ? `, after ${keys.join(", ")}` : "");
const WAIT_STATE = {
  standing: "the screen tells the owner to hold off",
  over: "over",
  skipped: "not over, and the owner went ahead",
};

/** A wait as a thread reads it: what it is for, where each part of that stands, and why. */
function waitLines(wait: Wait, place: number, chain: Chain): string[] {
  const now = Date.now();
  return [
    `  ${place}. ${wait.key}: a wait${afterWords(wait.after)} [${WAIT_STATE[waitState(wait, chain, now)]}]`,
    ...(wait.from ? [`     from: ${wait.from} (${Date.parse(wait.from) <= now ? "it has come" : "not yet"})`] : []),
    ...(wait.chain
      ? [`     chain: ${wait.chain.rowId} (${wait.chainDoneAt ? `done, seen ${wait.chainDoneAt}` : wait.chain.total ? `${wait.chain.done} of ${wait.chain.total} steps done` : "that row has no chain yet"})`]
      : []),
    ...(wait.event ? [`     event: ${wait.event} (${wait.eventAt ? `happened, said ${wait.eventAt}` : "not said to have happened"})`] : []),
    `     why: ${wait.why}`,
  ];
}

// How many rows one search lists in full, and about how many characters of each passage. Enough to
// see which row to read, and little beside what reading it costs.
const FOUND_SHOWN = 10;
const PASSAGE_CHARS = 320;

/** One row or design doc a search found: what it is, then the places in it that have the words. */
function foundBlock({ row, doc, above, archived, passages, missing }: Result, query: Query): string {
  const facts = [doc ? "a doc: read it with doc" : row.status, above.length ? `under ${above.map((other) => other.id).join(" > ")}` : null, archived ? "archived" : null].filter(Boolean);
  return [
    `- ${row.id}: ${row.title} [${facts.join("; ")}]`,
    ...(missing.length ? [`    does not have: ${missing.join(", ")}`] : []),
    ...passages.map((passage) => `    ${passage.label}: ${excerpt(passage.text, query.terms, PASSAGE_CHARS)}`),
  ].join("\n");
}

function foundReport(results: Result[], query: Query): string {
  if (results.length === 0) {
    return `No row or doc has any of these words: ${query.terms.map((term) => term.words).join(", ")}. Search reads words, not meaning, so try others the text may use, or call tree to go by the titles.`;
  }
  const docs = results.some((result) => result.doc);
  const shown = results.slice(0, FOUND_SHOWN);
  const more = results.slice(FOUND_SHOWN);
  const every = results.some((result) => result.missing.length === 0);
  return [
    `${countFound(results)}${results.length === 1 ? "" : ", best first"}${every ? "" : ". None has all of the words"}. Each shows the places that fit best, cut short: read the ${docs ? "row or the doc" : "row"} for the whole of it.`,
    ...shown.map((result) => foundBlock(result, query)),
    ...(more.length ? [`And ${more.length} more: ${more.map((result) => result.row.id).join(", ")}. Add a word to narrow it.`] : []),
  ].join("\n");
}

/** What a thread should know about the file it just saved: what the owner did just before, and what in it does not fit together. */
async function notesOn(db: Db, { row, doc, before }: Saved, unread: boolean): Promise<string[]> {
  const notes: string[] = [];
  if (row.onYou.length) notes.push(`On the owner now: ${row.onYou.map((step) => `"${step.text}"`).join(", ")}.`);
  else if (saysOnYou(row.status)) notes.push(`The status says "${row.status}", and no open step of the plan is the owner's. Start what they have to do with "Press: ", "Decide: " or "Try: ", or set another status.`);
  const ticked = new Set(planSteps(doc.body).flatMap((step) => (isHis(step) && step.done ? [step.ask.words] : [])));
  for (const step of row.onYou) {
    const { ask } = planSteps(doc.body).find((one) => one.key === step.key)!;
    if (ticked.has(ask.words)) notes.push(`"${step.text}" is in the plan as an open step and as a ticked one. If the owner has ticked it, take the open one out. If something new is on them, say what is new.`);
  }
  if (!before) return notes;
  const saves = await ownerSaves(db, row.id, SAVES_SHOWN, before.version);
  // What they saved right before this change, which an edit may have been made without knowing of.
  const missed = unread ? saves.filter((save, index) => save.version === before.version - index) : [];
  if (missed.length) notes.push(`The owner saved this row on the screen since a thread last wrote it. If you have not read that yet, it is this:\n${missed.map(saveBlock).join("\n")}`);
  const was = fieldsOf(before.body);
  const last = saves.at(0);
  if (was && last && isDone(was.status) && !isDone(row.status) && isDone(fieldsOf(last.after)?.status ?? "")) {
    notes.push(`The row was Done by what the owner did on the screen at ${last.at}, and now says "${row.status}". If they have not asked for more in a thread since, set it back to Done and tell them in your thread what you think is left.`);
  }
  return notes;
}

/** \`unread\`: the thread may not have read the version it changed. */
async function saved(db: Db, made: Saved, { unread = false } = {}): Promise<string> {
  const { row, doc, before } = made;
  const lines = [[before ? `"${row.id}" is now at version ${doc.version}` : `Made the row "${row.id}"`, `status "${row.status}"`, plan(doc)].filter(Boolean).join(", ") + "."];
  // From here on the file is saved. Whatever fails now must not read as if it was not, or the thread would send it again.
  try {
    lines.push(...(await notesOn(db, made, unread)));
  } catch (error) {
    console.error("backboard connector: the notes on a saved row failed", error);
    lines.push("It is saved. Whether the owner has saved something on this row since you read it could not be looked up, so read the row again.");
  }
  return [...lines, ...(await shownReports(db, doc.body))].join("\n");
}

const curlWith = (pass: string) => `curl -sS --fail-with-body -H "Authorization: Bearer ${pass}"`;

/** What a thread needs to send design docs from its shell, and to fetch them. */
function docHelp(base: string, pass: string): string {
  return `A design doc is a markdown file in your shell. It opens with its fields, and its text is under them:

---
title: How an export goes out
about: The design of the export, agreed with the owner on Dec 30. Built, and still how it works
row: export-button
---

about is one line on what the doc is and whether it still holds. It stands beside the title wherever the doc is listed, and a thread decides by it whether to read the doc. row is the id of the row it belongs to. Write the text as you would a row's doc: d2 blocks and images show there too.

To add one, send the file:

${curlWith(pass)} --data-binary @design.md ${base}/doc

The answer has the doc's id, and its address for a link in a row's file or in another doc: [How an export goes out](${docPath("<id>")})

To pick the id yourself, add a line doc: <id> to its fields. Do that where a send may be tried again, as in a script: the second one is then refused, and does not become a second doc.

To change one, fetch it, change that file and send it the same way. It opens with two lines more, doc and version, which say what your file is a change of. Leave them as they are. After you have sent it, fetch it again before the next change. Fetch it again too when a send is refused because another thread has changed the doc. Give the file a new name each time, so that no change of yours is written over:

${curlWith(pass)} -o <new-name>.md ${base}/doc/<id>

For a change of a few lines, edit with doc is enough. To move a doc to another row, change its row. To take it off the list, give it archived: true. Every version is kept.

This works for ${PASS_MINUTES} minutes, for as many docs as you like. Then call doc again. Keep the pass out of files and messages.`;
}

/** What a thread needs to send images from its shell, and to fetch them. */
function imageHelp(base: string, pass: string): string {
  const curl = curlWith(pass);
  return `To add an image to a doc, send the file from your shell (${IMAGE_KINDS}, ${MAX_IMAGE_MB} MB at most):

${curl} --data-binary @shot.png ${base}/image

The answer has the line to put in the doc with write or edit. Change its words to say what the image shows: ![What it shows](${imagePath("<id>")})

To look at an image a doc has, save it and open the file:

${curl} -o shot.png ${base}${imagePath("<id>")}

This works for ${PASS_MINUTES} minutes, for as many images as you like. Then call image again. Keep the pass out of files and messages.`;
}

const BY = z
  .string()
  .max(200)
  .optional()
  .describe("Who is writing: your thread's title. The screen shows it beside the time of the last change.");

/** Registers the eight calls on an MCP server. `getGitHub` gives the client a declared chain is read with, or null when no token is set. */
export function registerTools(
  server: McpServer,
  getDb: () => Promise<Db>,
  getGitHub: () => GitHub | null = () => githubFromEnv(),
  env: Record<string, string | undefined> = process.env,
): void {
  const baseOf = (request: Request | undefined) => (request ? baseUrl(request, env) : (env.BACKBOARD_URL ?? ""));

  server.registerTool(
    "tree",
    {
      title: "List rows",
      description:
        "List the rows, each parent followed by the rows under it: id, title, status, plan progress, how far its merge chain is and where it stands, and how many things are on the owner. Start here to find your row.",
      inputSchema: z.object({
        under: z.string().optional().describe("List only this row and the rows under it."),
        include_archived: z.boolean().optional().describe("Also list archived rows. Default false."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ under, include_archived }) =>
      answer("tree", async () => {
        const db = await getDb();
        let rows = await listRows(db, { includeArchived: include_archived });
        let baseDepth = 0;
        if (under !== undefined) {
          const start = rows.findIndex((row) => row.id === under);
          if (start === -1) throw new UserError(`There is no row "${under}". Call tree with no arguments to see the rows.`);
          baseDepth = rows[start].depth;
          let end = start + 1;
          while (end < rows.length && rows[end].depth > baseDepth) end += 1;
          rows = rows.slice(start, end);
        }
        if (rows.length === 0) return "There are no rows yet. Make the first one with write.";
        const chains = await readChains(db);
        return rows.map((row) => treeLine(row, baseDepth, chains)).join("\n");
      }),
  );

  server.registerTool(
    "search",
    {
      title: "Search rows and docs",
      description:
        "Find rows and design docs by the words in them: titles, docs with their plans, what a row waits on, and the pull requests and waits of merge chains. Use it to find where something was decided, a rule, a name or a pull request, when no title says it. Returns what it found best first, each with the places that match. It looks in the newest version of each doc, and in archived rows too.",
      inputSchema: z.object({
        query: z
          .string()
          .max(MAX_QUERY)
          .describe(
            'The few words the text would use, not a question: "diagram library", "backend#226", "OPS_ALERT_USER_IDS". A word finds its other endings too (merge finds merged). Put words in double quotes to find them side by side.',
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query: input }) =>
      answer("search", async () => {
        const query = parseQuery(input);
        if (!query) throw new UserError("Give search at least one word, of two letters or more.");
        return foundReport(await search(await getDb(), query), query);
      }),
  );

  server.registerTool(
    "read",
    {
      title: "Read a row or a design doc",
      description:
        "Read one row: its file (its fields, its plan and the rest of its doc), what the owner last saved in it on the screen, its merge chain, the file of every row above it (top first), the rows right under it, and the names of the design docs of all of these. Or read one design doc, with doc in place of row. Read your row before you work, and again when you come back to it: the rows above it hold the plan and the rules you work under, and nothing else tells you what the owner did.",
      inputSchema: z.object({
        row: z.string().optional().describe("The row's id, as tree lists it. Give this or doc."),
        doc: z.string().optional().describe("The id of a design doc, as a read of its row lists it, to read that instead of a row."),
        above: z
          .boolean()
          .optional()
          .describe("Include the files of the rows above. Default true. Pass false when you have already read them in this session."),
        version: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Read this earlier version of the row's own file, or of the design doc, instead of the newest."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ above, version, ...asked }) =>
      answer("read", async () => {
        const { row, design } = target(asked);
        const db = await getDb();
        if (design !== undefined) return await designDocRead(db, design, version);
        const found = await readRow(db, row).catch(async (error) => {
          // A thread whose tools are older than the docs knows only rows, and tries a doc's id as one.
          if (!(await listDesignDocs(db)).some((doc) => doc.id === row)) throw error;
          throw new UserError(`"${row}" is a design doc, not a row. Give its id as doc in place of row. If your tool does not show that field, your session read the tool before it had one: send it all the same.`);
        });
        const newest = found.doc.version;
        const doc = version === undefined ? found.doc : await docAt(db, row, version);
        if (!doc) throw new UserError(`"${row}" has no version ${version}. Its newest version is ${newest}.`);
        const saves = await ownerSaves(db, row, SAVES_SHOWN);
        const beside = docsByRow(await listDesignDocs(db));
        const docsOf = (id: string, whose: string) => (beside.has(id) ? [`The design docs of ${whose}, by id, the last changed first. Read one with doc:\n${docList(beside.get(id)!)}`] : []);
        const parts = [
          ...(above !== false && found.above.length
            ? ["The rows above this one, top first:", ...found.above.map((entry) => fileBlock(entry.row.id, entry.doc))]
            : []),
          doc.version === newest ? "This row:" : `This row as it was at version ${doc.version} (the newest is ${newest}):`,
          fileBlock(row, doc),
          ...(saves.length ? ["What the owner saved in this row on the screen, newest first. It is all in the file.", ...saves.map(saveBlock)] : []),
          chainBlock(await readChain(db, row)),
          found.children.length
            ? `The rows right under this one:\n${found.children.map((child) => treeLine(child, child.depth)).join("\n")}`
            : "No rows under this one.",
          ...docsOf(found.row.id, "this row"),
          ...(above === false ? [] : found.above.flatMap((entry) => docsOf(entry.row.id, `the row above, "${entry.row.id}"`))),
        ];
        return parts.join("\n\n");
      }),
  );

  server.registerTool(
    "write",
    {
      title: "Write a row",
      description:
        'Make a row, or replace the whole of one, by writing its file: its fields between two lines of ---, then its doc in markdown. The version it had is kept. For a small change, such as a status or a step of the plan, use edit instead. A new row needs only its title: "---\\ntitle: Fix the export button\\nparent: web-app\\n---".',
      inputSchema: z.object({
        row: z
          .string()
          .optional()
          .describe("The row's id. For a new row, the id to give it (lowercase letters, digits, hyphens), or leave it out to have one made from the title."),
        body: z.string().describe('The whole file. Its fields are title, status, waiting_on, thread, parent and archived, one to a line. One you leave out stays as it is, and one with nothing after it is cleared. Keep "## Plan" in its fixed form.'),
        if_version: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("The version you read. Needed for a row that is there already: the write is refused when someone saved the row since, so you never write over what you have not seen."),
        after: z.string().optional().describe("Only to place the row among the ones beside it: the id of the row to put it after, or an empty string to put it first."),
        by: BY,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ row, body, if_version, after, by }) =>
      answer("write", async () => {
        const db = await getDb();
        return await saved(db, await writeFile(db, { row, body, ifVersion: if_version, after, by }));
      }),
  );

  server.registerTool(
    "edit",
    {
      title: "Edit a row or a design doc",
      description:
        'Change one exact piece of a row\'s file, or add text at its end. Use it for everything small: set a field ("status: In progress" to "status: In review"), tick a step of the plan ("- [ ] step" to "- [x] step"), add a step, or add a note, on your own row or its parent. One edit can change several lines that stand together. With doc in place of row it changes a design doc the same way.',
      inputSchema: z.object({
        row: z.string().optional().describe("The row's id. Give this or doc."),
        doc: z.string().optional().describe("The id of a design doc, to change that instead of a row."),
        old: z
          .string()
          .optional()
          .describe("The exact text to replace. It has to be in the file exactly once. Leave out to add new at the end of the doc."),
        new: z.string().describe("The text to put in its place, or to add at the end. An empty string removes old."),
        by: BY,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ old, new: replacement, by, ...asked }) =>
      answer("edit", async () => {
        const { row, design } = target(asked);
        const db = await getDb();
        if (design !== undefined) {
          const { doc, shown } = await editDesignDoc(db, { doc: design, old, new: replacement, by });
          return [`The doc "${doc.id}" is now at version ${doc.version}.`, ...(await shownReports(db, shown.body))].join("\n");
        }
        return await saved(db, await editFile(db, { row, old, new: replacement, by }), { unread: true });
      }),
  );

  server.registerTool(
    "image",
    {
      title: "Add or fetch images",
      description: `Put an image in a row's doc, such as a screenshot, a mock, a chart or a GIF, or look at one that is there. A doc shows an image as ![what it shows](${imagePath("<id>")}). The file does not go through this call: it gives you a short-lived pass and the two commands to run in your shell, one that sends a file and answers with the line for the doc, one that saves an image to a file you can open.`,
      inputSchema: z.object({ by: BY }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ by }, context) =>
      answer("image", async () => {
        const pass = newPass("image", by?.trim() || null, env);
        if (!pass) throw new ConfigError("BACKBOARD_CONNECTOR_TOKEN is not set.");
        return imageHelp(baseOf(context.http?.req), pass);
      }),
  );

  server.registerTool(
    "doc",
    {
      title: "Add, change or fetch design docs",
      description: `Put a design doc on a row (a design, a spec, a report, review notes: what is long and read only when it is needed), change one, or fetch one as a file. The text does not go through this call: it gives you a short-lived pass, the form of the file, and the two commands to run in your shell, one that sends the file, one that fetches a doc. To only read one, call read with doc.`,
      inputSchema: z.object({ by: BY }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ by }, context) =>
      answer("doc", async () => {
        const pass = newPass("doc", by?.trim() || null, env);
        if (!pass) throw new ConfigError("BACKBOARD_CONNECTOR_TOKEN is not set.");
        return docHelp(baseOf(context.http?.req), pass);
      }),
  );

  server.registerTool(
    "chain",
    {
      title: "Declare a row's merge chain",
      description:
        "Declare the pull requests a row's work ends in, as a small graph of steps: the plan step each pull request belongs to, what each waits for, the checks that make it ready to merge, and the checks that make it done. The whole chain is replaced each time, and Backboard reads each pull request from GitHub right away, so one that is already merged shows as merged. What a pull request does is not passed here: the screen shows the first paragraph of its description on GitHub, so open each description with a short blurb in plain prose on what it does and why the owner should care. A step can also be a wait, which merges nothing: it tells the owner to hold off until a time, another row's chain or an event, and why. Declare one when the chain could merge now and should not yet; it does not hold the merge. The owner starts the chain from the screen, and Backboard then merges each step when its turn comes. Declaring it again stops a running chain until the owner starts it again.",
      inputSchema: z.object({
        row: z.string().describe("The row's id."),
        steps: z
          .array(
            z.object({
              pr: z.string().optional().describe('The pull request: "owner/repo#123", or its GitHub URL. Every step has this or wait.'),
              wait: z
                .object({
                  why: z.string().max(MAX_WHY).describe("Why the owner should hold off until then, in a sentence or two of plain prose."),
                  from: z.string().optional().describe('The earliest time to merge the steps after it, with its zone: "2026-12-26T09:00:00-06:00". The screen shows it in the owner\'s own zone.'),
                  chain: z.string().optional().describe("The id of another row whose merge chain has to be done first. Backboard sees when it is, and draws a line between the two in the graph of all chains."),
                  event: z
                    .string()
                    .max(MAX_EVENT)
                    .optional()
                    .describe('What has to happen first, when no time or chain says it, in words that read on from "Wait until": "the new job has run one clean night".'),
                  happened: z.boolean().optional().describe("true once the event has happened. Left out, it stays as it was."),
                })
                .optional()
                .describe("Instead of pr: something the owner should hold off for before the steps that name this one in after. It has from, chain or event, or more than one when all have to be so. It needs a key, and takes no ready, needs, reviews, done, method or plan."),
              key: z
                .string()
                .optional()
                .describe('A short name for the step, used in after. Left out, it is "<repo>-<number>", such as "backend-226". A wait has to have one.'),
              after: z
                .array(z.string())
                .optional()
                .describe("The keys of the steps that must be done before this one is merged. Left out, the step waits for nothing."),
              ready: z
                .array(z.string())
                .optional()
                .describe('The checks that must pass before the merge: "ci", "threads". Left out, it is ["ci", "threads"]. An empty list means none. Leave "ci" out where no check runs on pull requests.'),
              needs: z
                .array(
                  z.object({
                    check: z.string().describe("The check's name, as GitHub shows it on the pull request."),
                    step: z.string().describe("The key of the step that has to be done first. This step comes after it, by its after."),
                    why: z.string().max(MAX_WHY).describe("Why the check cannot pass before that, in a sentence of plain prose for the owner."),
                  }),
                )
                .max(MAX_NEEDS)
                .optional()
                .describe(
                  'The checks of this pull request that are red only until another step of the chain is done. Until then the screen says that the check waits for that step, not that it failed, and once it is done Backboard has the check run again. Every other red check still holds the step. Needs "ci" in ready.',
                ),
              reviews: z
                .array(
                  z.object({
                    any_of: z
                      .array(z.string())
                      .max(MAX_REVIEWERS)
                      .describe("Who can give this review. One of them is enough. Each is a login on GitHub, or the heading that a reviewer with no login of its own opens its reviews with."),
                    why: z.string().max(MAX_WHY).optional().describe("Why this pull request needs it, in a sentence of plain prose for the owner."),
                  }),
                )
                .max(MAX_REVIEWS)
                .optional()
                .describe("The reviews the pull request needs before the merge. Every entry has to be there. Said on every pull request that is not merged yet: an empty list means that it needs none."),
              done: z
                .array(z.string())
                .optional()
                .describe('The checks that must pass after the merge for the step to count as done: "deployed" or "deployed:<environment>". Left out, it is ["deployed"]. Give an empty list where a merge deploys nothing.'),
              method: z.enum(["merge", "squash", "rebase"]).optional().describe("How to merge. Left out, a merge commit."),
              plan: z
                .string()
                .max(MAX_PLAN)
                .optional()
                .describe('The plan step this pull request belongs to, in the words of that step of the row\'s plan.'),
            }),
          )
          .max(MAX_STEPS)
          .describe("Every step, in the order to show them. An empty list removes the chain."),
        by: BY,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ row, steps, by }) =>
      answer("chain", async () => {
        const db = await getDb();
        await reviewsSaid(db, row, steps);
        const declared = await declareChain(db, { row, steps, by });
        let chain = declared.chain;
        const lines = [chain ? `The merge chain of "${row}" is declared.` : `The row "${row}" has no merge chain now.`];
        if (declared.stopped) {
          lines.push("It was running, and declaring it again stopped it. Nothing more is merged until the owner starts it again. The screen puts it on the owner by itself once it is ready to start.");
        }
        if (chain) {
          // Read GitHub now, so the screen says at once which pull requests are merged, ready or held up.
          // A chain just declared is not started, so this merges nothing.
          lines.push(await readDeclared(db, getGitHub(), row));
          chain = await readChain(db, row);
          const steps = chain?.steps ?? [];
          const names = (some: typeof steps) => some.map((step) => step.key).join(", ");
          if (steps.some((step) => step.summary)) {
            lines.push(
              "Under each step the owner reads the summary shown below, the first paragraph of the pull request's description. Where it does not say in plain prose what the pull request does and why the owner should care, edit the description: the screen follows it.",
            );
          }
          const noSummary = steps.filter((step) => step.title && !step.summary);
          if (noSummary.length) {
            lines.push(
              `No opening paragraph was found in the description of ${names(noSummary)}, so the screen shows only the title there. Open the description with a short blurb on what the pull request does and why the owner should care.`,
            );
          }
          lines.push(...steps.flatMap(unknownChecks), ...steps.flatMap(missingReviews));
          const noPlan = steps.filter((step) => !step.plan);
          if (noPlan.length) {
            lines.push(`No plan step is said on ${names(noPlan)}. Give plan when the row's doc has a plan, so the owner sees which step each merge finishes.`);
          }
        }
        lines.push("", chainBlock(chain));
        return lines.join("\n");
      }),
  );
}

// How long the read made at declaration may go on starting new steps. The thread is waiting for its
// answer, and a GitHub that does not answer costs seconds a step: past this, the rest stay unread.
const DECLARE_READ_MS = 20_000;

/**
 * Reads GitHub for a chain that was just declared, and says in a line how that
 * went. The chain is declared either way. What GitHub could not be read for is
 * read again by itself. What this ran out of time for waits for GitHub's next
 * report, or for the owner's Check again.
 */
async function readDeclared(db: Db, github: GitHub | null, row: string, budgetMs = DECLARE_READ_MS): Promise<string> {
  if (!github) return "GitHub was not read: BACKBOARD_GITHUB_TOKEN is not set on the server.";
  try {
    const { errors } = await advance(db, github, row, "all", { deadline: Date.now() + budgetMs });
    return errors.length
      ? `GitHub could not be read for every step, and those are left as they were (a new step shows as not read): ${errors.join("; ")}`
      : "Read from GitHub just now.";
  } catch (error) {
    console.error("backboard connector: reading a declared chain failed", error);
    return "GitHub could not be read just now, so the steps show as not read. The owner's Check again reads them.";
  }
}

/**
 * The connector as one web handler: the token check first, then MCP. The
 * route file mounts it; tests call it directly.
 */
export function createConnector(
  getDb: () => Promise<Db>,
  env: Record<string, string | undefined> = process.env,
  getGitHub: () => GitHub | null = () => githubFromEnv(env),
): (request: Request) => Promise<Response> {
  const handler = createMcpHandler((server) => registerTools(server, getDb, getGitHub, env), {
    serverInfo: { name: "backboard", version: "1.0.0" },
    instructions: INSTRUCTIONS,
  });
  return async (request) => refuse(request, env) ?? (await retired(request.clone())) ?? handler(request);
}

/**
 * Until December 2026 a row's fields and the lines on the owner were changed with a call of their
 * own, `set`. A session from before that still calls it, and is told how it is done now.
 */
async function retired(request: Request): Promise<Response | null> {
  const asked = request.method === "POST" ? await request.json().catch(() => null) : null;
  if (asked?.method !== "tools/call" || asked.params?.name !== "set") return null;
  const said = `Nothing was changed: there is no set any more. A row is one markdown file now, with its fields at its top, and it is changed with edit and write. Call read to see it. Then edit the line of the field, such as "status: In progress" to "status: In review". What is on the owner is the open steps of "## Plan" that start with "Press: ", "Decide: " or "Try: ", so add such a step there, and never send a list of them. When the owner ticks one on the screen it is ticked in the file. Once nothing of theirs is left, a status On you becomes "${ANSWERED}", or Done when the whole plan is done. To make a row, call write with its file.`;
  return Response.json({ jsonrpc: "2.0", id: asked.id ?? null, result: failed(said) });
}
