import type { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "mcp-handler";
import { z } from "zod";

import { readAsk } from "./asks";
import { advance, checkSteps, declareChain, MAX_PLAN, MAX_STEPS, prName, readChain, readChains, type Chain, type Step, type StepInput } from "./chain";
import { chainStatus } from "./chain-status";
import { refuse } from "./connector-auth";
import { ConfigError, type Db } from "./db";
import { diagramReport } from "./diagrams";
import { githubFromEnv, type GitHub } from "./github";
import { baseUrl } from "./github-oauth";
import { newPass, PASS_MINUTES } from "./image-pass";
import { IMAGE_KINDS, imagePath, imageReport, MAX_IMAGE_MB } from "./images";
import { MAX_NEEDS, sameCheck } from "./needs";
import { MAX_REVIEWERS, MAX_REVIEWS, reviewCheck, reviewLabel } from "./reviews";
import { excerpt, parseQuery, type Query, type Result } from "./search";
import { search } from "./search-text";
import {
  docAt,
  editDoc,
  listRows,
  markStands,
  markWrittenOver,
  readRow,
  setRow,
  UserError,
  writeDoc,
  type Doc,
  type Row,
  type RowWithDoc,
  type SetRowResult,
  type TreeRow,
} from "./store";
import { MAX_QUERY } from "./view";
import { everyStep, isWait, MAX_EVENT, MAX_WHY, untilWords, waitState, type Wait } from "./waits";

/**
 * What Claude gets: eight calls and the text below. Backboard checks nothing a
 * thread writes in a row or a doc, so this text is the only thing that keeps
 * the rows and the fixed part of a doc in shape. The one thing it holds a
 * thread to is what the owner did from the screen (see ownerMove in store.ts). Change it with care: every
 * thread that has the connector reads it when its session starts.
 */
export const INSTRUCTIONS = `Backboard is where this project's work is organized. It stores rows and their docs and shows them to the owner on one screen. It checks nothing you write and works nothing out from it: a row says what a thread wrote there, so keep what you write true.

A row is one piece of work: a title, a status, what is on the owner, and optionally a link to its thread, a doc, a merge chain, and rows under it. Rows nest to any depth.

Before you work
- Call tree and find your row. If there is none, create it with set, under the row the work belongs to.
- Call search for what titles do not say: where something was decided, which row holds a rule or a pull request, whether work like yours already has a row. Search before you ask the owner what they may have settled already, and before you create a row.
- Call read on your row. It returns your row's doc and the doc of every row above it. Those docs hold the plan and the rules you work under. Follow them. If your work has to depart from one, tell the owner and write down what they decide; never depart quietly.

While you work, keep your row true
- status: a word or two, set whenever it changes. Use one of these when it fits: Not started, In progress, Waiting, In review, On you, Later, Done. While you wait for something, set status to Waiting and waiting_on to what you wait for and until when.
  The screen lists rows in three sections, and two status words decide where a top-level row sits, so write them exactly. Done, with every row under it Done too, puts it under Done. Later, with every row under it Later or Done, puts it under Later. Every other row is under Live. Later and Done stay closed until the owner opens them, so set Done only when the work is finished and nothing is left on the owner, set Later only for work nobody is on, and give any other state its own word.
- on_you: every decision or action the owner owes on this row, one line each, written so they can act on it without opening the thread. The owner reads the lines of all rows as one list, in parts, and the word a line starts with puts it in its part:
  "Press: " for what only the owner can do and work waits for, such as a setting or a secret. "Decide: " for a question that needs an answer. "Try: " for something to look at or try, or an optional chore, that no work waits for.
  A merge chain needs no line: the list shows it by itself once it is ready to start.
  Send the whole list each time. An empty list clears it. Clear a line when they have done it. Lines that start with "Merge chain:" are Backboard's own, about a running chain: they stay whatever you send. A line the owner ticked off on the screen stays off whatever you send: see below.
- thread_url: the link to your thread.

What the owner does on the screen
The owner can make two moves on a row from the screen. Each is his word about his side of the row, and Backboard keeps it as his: read, set and tree show it.
- He ticks off a line that is on him: he has done it, decided it or seen it. The line leaves on_you and stays off. If you send the same line again, Backboard leaves it out and says so. When something new is on him, write a new line that says what is new.
- He marks the row Done. The status becomes Done and every line on him is ticked off. Leave the status as he marked it. Set another status only when he has asked for more work on the row since, in a thread. If you think something is left, tell him in your thread and leave the row as it is.
He can undo either move on the screen. Backboard does not tell a thread when he makes a move, so read your row before you write to it, and go by what it says now, not by what you remember of it.

The doc
A doc is markdown and yours to shape. One section has a fixed form, because the screen draws it:
- "## Plan" is a checklist, one step per line: "- [ ] step", and "- [x] step" once it is done. The screen shows done of total as a bar. Tick a step with edit when it is done. Add a step with edit when the work grows.
Everything else is free text: rules the owner set (with their own words and the date), lessons, design notes, open questions. Write what the next thread needs in order to work without asking again, not a log of status updates.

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
- plan: the plan step the pull request belongs to, in the words of that line of "## Plan" in the row's doc, so the owner sees which step the merge finishes. Give it on every step of a row that has a plan.
Which reviews a pull request needs follows from the owner's rules, in the project's own instructions or in the docs above your row. Never leave one that is still missing to be known, in chat or in the doc: declare it in reviews, where each entry is one review that has to be there.
- any_of: who can give it. One of them is enough, so two reviews that are both needed are two entries. A name is the reviewer's login on GitHub, a person's or a bot's. For a reviewer with no login of its own it is the heading its reviews open with.
- why: why this pull request needs it, in a sentence for the owner. Leave it out when there is nothing to say.
A submitted review counts, and so does a bot that read the pull request and had nothing to say: its thumb up, or its own check run that passed. A comment is no review, and neither is a check run that was skipped or ran into a limit. Do not name a bot on a repository where it only writes summaries: its check passes there too. A review stays good when commits come after it, and the screen says how many did, so ask for another one when they change much. Any reviewer who asks for changes holds the step until the same one is content, named in reviews or not. The owner can go ahead past the reviews with a button of his own.
A reviewer that has to post under somebody else's login signs its review: it submits a review, not a comment, whose first line is a heading with the reviewer's name and nothing else, and whose next line is "**Verdict:** clear" or "**Verdict:** fix first". The newest one under a heading is the one that stands. Backboard counts it only from a login that can write to the repository.
A check can be red for a reason that another step of the chain takes away: a contract that is compared with a registry another step brings it to, say. First see whether that has to be so, since a check that can be green before the merge says more than one that cannot. Where it has to, never leave it to be known, in chat or in the doc: declare it in needs, on the step whose check it is.
- check: its name, as GitHub shows it on the pull request. step: the key of the step that has to be done first. This step comes after it.
- why: why it cannot pass before, in a sentence for the owner.
Until that step is done the screen says that the check waits for it, not that it failed, and the chain can be started. Once it is done, Backboard has GitHub run the check again, so do not do that yourself. A red check that no need names holds its step as ever, and so does one that is red again after that.
A step can also be a wait: something the owner should hold off for before he merges the steps after it, and why. Declare one whenever a chain could merge today and should not yet, and say it there, not only in on_you or in chat. Do not put off declaring the chain instead. A wait has a key, which the steps after it name in after, and:
- from: the earliest time, with its zone. chain: another row whose merge chain has to be done first. event: something that has to happen first and that no time or chain says. Give one of them, or more when all have to be so.
- why: the reason, in a sentence or two for the owner.
The screen tells him to wait until then, and stops when it is over. Backboard sees by itself when a time has come and when the other chain is done. The screen also draws every chain on one graph, with a line for each wait that names another row's chain, so when a chain goes after another row's, say it with chain and not in the words of an event. An event is over when you say so: declare the chain again with happened set to true on that wait. A wait holds nothing: the owner can start the chain past it, and a started chain does not stop at one. Where merging too early would break something, say that in why.
Backboard reads everything else about a pull request from GitHub, when you declare the chain and whenever GitHub reports; you do not write a pull request's state or what it does anywhere in Backboard. A pull request that is already merged shows as merged. The owner starts the chain from the screen. The screen says by itself which chains are ready for that, so do not write a line for it in on_you. From the start on Backboard merges each step when the steps before it are done and its ready checks pass, and it stops at a step that fails, or whose deploy goes silent, and says so in on_you. While GitHub cannot be read, because its limit on requests is used up for one, a step says since when it may be behind and when it is read again. That happens by itself, so do not ask the owner to press Check again for it. Declare the whole chain again when the pull requests or their order change: that stops a running chain until the owner starts it again. Do not merge a pull request of a started chain yourself.

The opening of a pull request's description
Under each step the screen shows what the pull request does, and that is the first paragraph of its description on GitHub. The owner reads that paragraph instead of opening the pull request, so open every description with a blurb written for them:
- Say what the pull request does and why the owner should care: what is different for them, or for someone using the product, once it is merged.
- Write it as plain prose, in one paragraph. No file paths, no names of functions, tables or settings, no lists and no code: those belong further down the description.
- Keep it short and clear. A sentence or two is usual. Go longer when a shorter one would leave out something the owner needs to know. It is still a summary, not the write-up.
- A heading above the paragraph is fine. When the pull request changes, change the paragraph: the screen follows the description.

Where to write
- Write to your own row and to its parent. When your work changes the parent's plan (a step done, a new step needed), edit the parent's doc.
- A rule or decision from the owner that reaches beyond your row goes in the doc of the highest row it applies to, so that every thread under that row reads it.
- Use edit for a small change: it replaces one exact piece of text, or adds text at the end. Use write to replace a whole doc, and pass if_version so you never overwrite a change you have not read. Earlier versions are kept.
- Nothing is deleted. Set archived to true on a row that should leave the list.`;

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
  const facts = [
    row.status + (row.waitingOn ? ` (${row.waitingOn})` : ""),
    plan(row),
    chain ? chainFact(chain) : null,
    row.onYou.length ? `${row.onYou.length} on the owner` : null,
    markStands(row) ? `marked ${row.ownerMark!.status} by the owner` : null,
    row.docVersion ? `doc v${row.docVersion}` : "no doc",
    row.archived ? "archived" : null,
  ].filter(Boolean);
  return `${"  ".repeat(row.depth - baseDepth)}- ${row.id}: ${row.title} [${facts.join("; ")}]`;
}

// How many ticked lines a read lists. The newest are the ones a thread is likely to send again.
const TICKED_SHOWN = 20;

/** The owner's mark on a row's status, as a thread reads it: what he did, and what it asks of the thread. */
function markLine(row: Row): string | null {
  const mark = row.ownerMark;
  if (!mark) return null;
  const did = `owner: ${mark.by} marked this row ${mark.status} on the screen at ${mark.at}. Before that the status was "${mark.was.status}".`;
  if (markStands(row)) {
    return `${did} His mark stands: leave the status as it is unless he has asked for more work on this row since, in a thread.`;
  }
  if (markWrittenOver(row) && mark.overridden) {
    const { status, at, by } = mark.overridden;
    return `${did} Since then ${by ? `"${by}"` : "a thread"} set the status to "${status}", at ${at}. If the owner did not ask for that in a thread, set the status back to ${mark.status}.`;
  }
  // Written over, and the row says his word again since: nothing is left for a thread to weigh.
  return null;
}

function rowFacts(row: Row): string {
  const lines = [`row: ${row.id}`, `title: ${row.title}`, `status: ${row.status}`];
  const mark = markLine(row);
  if (mark) lines.push(mark);
  if (row.waitingOn) lines.push(`waiting_on: ${row.waitingOn}`);
  if (row.onYou.length) {
    lines.push("on_you:");
    for (const line of row.onYou) lines.push(`  - ${line}`);
  } else {
    lines.push("on_you: nothing");
  }
  if (row.ticked.length) {
    const shown = row.ticked.slice(-TICKED_SHOWN).reverse();
    const earlier = row.ticked.length - shown.length;
    lines.push("ticked off by the owner on the screen, newest first (these stay off on_you; when something new is on him, write a new line that says what is new):");
    for (const entry of shown) lines.push(`  - ${entry.line} (${entry.at})`);
    if (earlier > 0) lines.push(`  and ${earlier} earlier`);
  }
  lines.push(`thread_url: ${row.threadUrl ?? "none"}`);
  lines.push(`parent: ${row.parentId ?? "none (top level)"}`);
  if (row.archived) lines.push("archived: true");
  lines.push(`updated: ${row.updatedAt}${row.updatedBy ? ` by ${row.updatedBy}` : ""}`);
  return lines.join("\n");
}

/** What a thread's write ran into of the owner's: lines he had ticked off, and his mark on the status. */
function ownerNotes({ leftOut, overrode }: Pick<SetRowResult, "leftOut" | "overrode">): string[] {
  const notes: string[] = [];
  for (const entry of leftOut) {
    notes.push(
      `Left out of on_you: "${entry.line}". The owner ticked it off on the screen at ${entry.at}, and it stays off. If something new is on him, write a new line that says what is new.`,
    );
  }
  if (overrode?.overridden) {
    notes.push(
      `The owner marked this row ${overrode.status} on the screen at ${overrode.at}, and this call set the status to "${overrode.overridden.status}". His mark stands unless he has asked for more work on this row since, in a thread. If he has not, set the status back to ${overrode.status} and tell him in your thread what you think is left.`,
    );
  }
  return notes;
}

/** The lines a thread put on the owner without the word that says what each asks. They are kept as they are. */
function unsortedNote(row: Row): string[] {
  const unsorted = row.onYou.filter((line) => readAsk(line).kind === null);
  if (unsorted.length === 0) return [];
  return [
    `Not sorted in the owner's list: ${unsorted.map((line) => `"${line}"`).join(", ")}. Send on_you again with each line starting with "Press: " (only the owner can do it, and work waits for it), "Decide: " (a question that needs an answer) or "Try: " (to look at or try, or an optional chore; no work waits for it).`,
  ];
}

function docBlock(row: Row, doc: Doc | null): string {
  if (!doc) return `<doc row="${row.id}" version="0">\n(no doc yet)\n</doc>`;
  return `<doc row="${row.id}" version="${doc.version}" written="${doc.writtenAt}">\n${doc.body.replace(/\s+$/, "")}\n</doc>`;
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

/** One row a search found: what it is, then the places in it that have the words. */
function foundBlock({ row, above, archived, passages, missing }: Result, query: Query): string {
  const facts = [row.status, above.length ? `under ${above.map((other) => other.id).join(" > ")}` : null, archived ? "archived" : null].filter(Boolean);
  return [
    `- ${row.id}: ${row.title} [${facts.join("; ")}]`,
    ...(missing.length ? [`    does not have: ${missing.join(", ")}`] : []),
    ...passages.map((passage) => `    ${passage.label}: ${excerpt(passage.text, query.terms, PASSAGE_CHARS)}`),
  ].join("\n");
}

function foundReport(results: Result[], query: Query): string {
  if (results.length === 0) {
    return `No row has any of these words: ${query.terms.map((term) => term.words).join(", ")}. Search reads words, not meaning, so try others the text may use, or call tree to go by the titles.`;
  }
  const shown = results.slice(0, FOUND_SHOWN);
  const more = results.slice(FOUND_SHOWN);
  const every = results.some((result) => result.missing.length === 0);
  return [
    `${results.length === 1 ? "1 row" : `${results.length} rows, best first`}${every ? "" : ". No row has all of the words"}. Each shows the places that fit best, cut short: read the row for the whole of it.`,
    ...shown.map((result) => foundBlock(result, query)),
    ...(more.length ? [`And ${more.length} more: ${more.map((result) => result.row.id).join(", ")}. Add a word to narrow it.`] : []),
  ].join("\n");
}

async function saved(db: Db, doc: Doc): Promise<string> {
  const bar = plan(doc);
  const lines = [`The doc of "${doc.rowId}" is now version ${doc.version}${bar ? ` (${bar})` : ""}.`];
  // The doc is saved whatever its diagrams and images do; this only tells the thread how they came out.
  for (const report of [() => diagramReport(doc.body), () => imageReport(db, doc.body)]) {
    try {
      const said = await report();
      if (said) lines.push(said);
    } catch (error) {
      console.error("backboard connector: a report on a saved doc failed", error);
    }
  }
  return lines.join("\n");
}

/** What a thread needs to send images from its shell, and to fetch them. */
function imageHelp(base: string, pass: string): string {
  const curl = `curl -sS --fail-with-body -H "Authorization: Bearer ${pass}"`;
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
  server.registerTool(
    "tree",
    {
      title: "List rows",
      description:
        "List the rows, each parent followed by the rows under it: id, title, status, plan progress, how far its merge chain is and where it stands, how many things are on the owner, and whether it has a doc. Start here to find your row.",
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
        if (rows.length === 0) return "There are no rows yet. Create the first one with set.";
        const chains = await readChains(db);
        return rows.map((row) => treeLine(row, baseDepth, chains)).join("\n");
      }),
  );

  server.registerTool(
    "search",
    {
      title: "Search rows and docs",
      description:
        "Find rows by the words in them: titles, docs, what is on the owner (lines ticked off too), what a row waits on, and the pull requests and waits of merge chains. Use it to find where something was decided, a rule, a name or a pull request, when no title says it. Returns the rows best first, each with the places that match. It looks in the newest version of each doc, and in archived rows too.",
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
      title: "Read a row",
      description:
        "Read one row: its fields, its merge chain, its doc, the doc of every row above it (top first), and the rows right under it. Read your row before you work: the docs above it hold the plan and the rules you work under.",
      inputSchema: z.object({
        row: z.string().describe("The row's id, as tree lists it."),
        above: z
          .boolean()
          .optional()
          .describe("Include the docs of the rows above. Default true. Pass false when you have already read them in this session."),
        version: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Read this earlier version of the row's own doc instead of the newest."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ row, above, version }) =>
      answer("read", async () => {
        const db = await getDb();
        const found = await readRow(db, row);
        const parts: string[] = [rowFacts(found.row), chainBlock(await readChain(db, row))];
        if (above !== false && found.above.length) {
          parts.push(
            "The docs of the rows above this one, top first:",
            ...found.above.map((entry: RowWithDoc) => `${entry.row.title}\n${docBlock(entry.row, entry.doc)}`),
          );
        }
        let doc = found.doc;
        if (version !== undefined) {
          doc = await docAt(db, row, version);
          if (!doc) {
            throw new UserError(
              `The doc of "${row}" has no version ${version}. Its newest version is ${found.doc?.version ?? 0}.`,
            );
          }
        }
        parts.push(
          version !== undefined && doc && found.doc && doc.version !== found.doc.version
            ? `This row's doc as it was at version ${doc.version} (the newest is ${found.doc.version}):`
            : "This row's doc:",
          docBlock(found.row, doc),
        );
        parts.push(
          found.children.length
            ? `The rows right under this one:\n${found.children.map((child) => treeLine(child, child.depth)).join("\n")}`
            : "No rows under this one.",
        );
        return parts.join("\n\n");
      }),
  );

  server.registerTool(
    "set",
    {
      title: "Create or change a row",
      description:
        "Create a row (leave row out and give a title), or change fields of an existing row (give row). Only the fields you pass change. Use it to set your status, what you are waiting on, and what is on the owner.",
      inputSchema: z.object({
        row: z.string().optional().describe("The id of the row to change. Leave out to create a row."),
        id: z
          .string()
          .optional()
          .describe("Only when creating: the id to give the row (lowercase letters, digits, hyphens). Left out, one is made from the title."),
        title: z.string().optional().describe("The row's name, a few words. Required when creating."),
        parent: z
          .string()
          .optional()
          .describe('The id of the row this one sits under. An empty string puts it at the top level.'),
        status: z
          .string()
          .optional()
          .describe("A word or two: Not started, In progress, Waiting, In review, On you, Later, Done, or another that fits. Exactly Later or Done puts the row in a closed section of the screen."),
        waiting_on: z
          .string()
          .optional()
          .describe("While waiting: what for and until when, in one line. An empty string clears it."),
        on_you: z
          .array(z.string())
          .optional()
          .describe(
            'Everything the owner owes on this row, one line each. Start each line with the word for its part of the owner\'s list. "Press: " is for what only the owner can do and work waits for. "Decide: " is for a question that needs an answer. "Try: " is for something to look at or try, or an optional chore, that no work waits for. Write no line for a merge chain that is ready to start: the screen shows it by itself. The whole list is replaced; an empty list clears it.',
          ),
        thread_url: z.string().optional().describe("The link to the row's thread. An empty string clears it."),
        after: z.string().optional().describe("Place the row right after this sibling row."),
        first: z.boolean().optional().describe("Place the row first among its siblings."),
        archived: z.boolean().optional().describe("true takes the row, and every row under it, out of the list. false brings it back."),
        by: BY,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      answer("set", async () => {
        const db = await getDb();
        const { row, created, leftOut, overrode } = await setRow(db, {
          row: input.row,
          id: input.id,
          title: input.title,
          parent: input.parent === undefined ? undefined : input.parent.trim() === "" ? null : input.parent,
          status: input.status,
          waitingOn: input.waiting_on,
          onYou: input.on_you,
          threadUrl: input.thread_url,
          after: input.after,
          first: input.first,
          archived: input.archived,
          by: input.by,
        });
        const notes = [...ownerNotes({ leftOut, overrode }), ...(input.on_you ? unsortedNote(row) : [])];
        return [`${created ? "Created" : "Changed"} the row "${row.id}".`, ...notes, "", rowFacts(row)].join("\n");
      }),
  );

  server.registerTool(
    "write",
    {
      title: "Write a row's doc",
      description:
        "Replace a row's whole doc with new markdown, or give it its first doc. The old text is kept as an earlier version. For a small change, such as ticking a plan step, use edit instead.",
      inputSchema: z.object({
        row: z.string().describe("The row's id."),
        body: z.string().describe('The whole doc, in markdown. Keep "## Plan" in its fixed form.'),
        if_version: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("The doc version you read (0 when the row had no doc). The write is refused if the doc has changed since, so you never overwrite a change you have not seen."),
        by: BY,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ row, body, if_version, by }) =>
      answer("write", async () => {
        const db = await getDb();
        return await saved(db, await writeDoc(db, { row, body, ifVersion: if_version, by }));
      }),
  );

  server.registerTool(
    "edit",
    {
      title: "Edit a row's doc",
      description:
        'Change one exact piece of a row\'s doc, or add text at its end. Use it to tick a plan step ("- [ ] step" to "- [x] step"), add a step, or add a note, on your own row or its parent.',
      inputSchema: z.object({
        row: z.string().describe("The row's id."),
        old: z
          .string()
          .optional()
          .describe("The exact text to replace. It has to be in the doc exactly once. Leave out to add new at the end of the doc."),
        new: z.string().describe("The text to put in its place, or to add at the end. An empty string removes old."),
        by: BY,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ row, old, new: replacement, by }) =>
      answer("edit", async () => {
        const db = await getDb();
        return await saved(db, await editDoc(db, { row, old, new: replacement, by }));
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
        const pass = newPass(by?.trim() || null, env);
        if (!pass) throw new ConfigError("BACKBOARD_CONNECTOR_TOKEN is not set.");
        const request = context.http?.req;
        return imageHelp(request ? baseUrl(request, env) : (env.BACKBOARD_URL ?? ""), pass);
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
                .describe('The plan step this pull request belongs to, in the words of that line of "## Plan" in the row\'s doc.'),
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
    serverInfo: { name: "backboard", version: "0.15.0" },
    instructions: INSTRUCTIONS,
  });
  return async (request) => refuse(request, env) ?? handler(request);
}
