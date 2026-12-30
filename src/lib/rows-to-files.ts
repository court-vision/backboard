import { isDeepStrictEqual } from "node:util";

import { readAsk } from "./asks";
import type { Sql } from "./db";
import { fenceAfter, ITEM, planLines, splitDoc } from "./doc";
import { fileOf, readFile, type Fields } from "./front-matter";
import { changeSteps, hisSteps, planSteps } from "./plan";

/**
 * Part of migration 0012. Until then a row's fields and the lines on the owner stood in columns,
 * beside its doc. This writes them into a new version of the doc, and changes nothing else: the
 * lines on the owner become open steps of the plan, and the ones he had ticked off ticked steps.
 */

type Old = {
  id: string;
  parent_id: string | null;
  title: string;
  status: string;
  waiting_on: string | null;
  thread_url: string | null;
  archived: boolean;
  on_you: unknown;
  old_owner_ticked: unknown;
  version: number | null;
  body: string | null;
};

const list = (value: unknown): unknown[] => {
  const read: unknown = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(read) ? read : [];
};

const onOneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * A line that was on the owner, as the words of a step. Without a word that says what it asks a step
 * is not his, and the line was. What a merge chain had put there is read off the chain now.
 */
function asHis(line: string): string[] {
  const words = onOneLine(line);
  if (words.startsWith("Merge chain: ")) return [];
  return [readAsk(words).kind ? words : `Decide: ${words}`];
}

/** The line that would close the code block a doc leaves open at its end, or null when it leaves none open. */
function neverClosed(lines: string[]): string | null {
  let open: string | null = null;
  let closing: string | null = null;
  for (const line of lines) {
    const next = fenceAfter(line, open);
    if (open === null && next !== null) closing = `${/^ */.exec(line)![0]}${next}`;
    open = next;
  }
  return open && closing;
}

/** Adds steps to a doc's plan: after the steps that stand right under its heading, or as a plan of its own. */
export function withSteps(text: string, steps: string[]): string {
  if (steps.length === 0) return text;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const plan = planLines(lines);
  // A code block that is never closed goes on to the end of the doc, and would take the steps in.
  const open = neverClosed(lines);
  if (!plan) {
    const own = `## Plan\n${steps.join("\n")}`;
    if (text.trim() === "") return own;
    // Before a heading it is a section of its own. Before anything else it would take that in, so there it goes last.
    if (/^#{1,2}\s/.test(text.trimStart())) return `${own}\n\n${text.trimStart()}`;
    return `${text.trimEnd()}${open ? `\n${open}` : ""}\n\n${own}`;
  }
  const part = lines.slice(plan.from, plan.to).findIndex((line, index) => !plan.code[plan.from + index] && /^ {0,3}#{1,6}\s/.test(line));
  let end = part === -1 ? plan.to : plan.from + part;
  while (end > plan.from && lines[end - 1].trim() === "") end -= 1;
  if (open && part === -1 && plan.to === lines.length) lines.splice(end++, 0, open);
  const last = end > plan.from ? lines[end - 1] : null;
  const joined = last === null || ITEM.test(last) || /^\s/.test(last);
  lines.splice(end, 0, ...(joined ? [] : [""]), ...steps, ...(lines[end] !== undefined && lines[end].trim() !== "" ? [""] : []));
  return lines.join("\n");
}

export async function rowsToFiles(sql: Sql): Promise<void> {
  const rows = await sql.query<Old>(
    `select r.*, d.version, d.body from rows r
       left join (select distinct on (row_id) row_id, version, body from docs order by row_id, version desc) d on d.row_id = r.id`,
  );
  for (const row of rows) {
    const open = list(row.on_you).map(String).flatMap(asHis);
    const ticked = list(row.old_owner_ticked).flatMap((entry) => asHis((entry as { line: string }).line)).filter((line) => !open.includes(line));
    // A thread may have kept a line in its plan too, in the same words. That step then says what the line said.
    const doc = (row.body ?? "").replace(/\r\n?/g, "\n");
    const steps = planSteps(doc);
    const same = (line: string) => steps.filter((step) => onOneLine(step.text) === line);
    const told = [
      ...ticked.flatMap((line) => same(line).map(({ key }) => ({ key, done: true, note: "" }))),
      ...open.flatMap((line) => (same(line).every((step) => step.done) ? same(line).slice(-1).map(({ key }) => ({ key, done: false, note: "" })) : [])),
    ];
    const isNew = (line: string) => same(line).length === 0;
    const text = withSteps(changeSteps(doc, told, "").text, [
      ...ticked.filter(isNew).map((line) => `- [x] ${line}`),
      ...open.filter(isNew).map((line) => `- [ ] ${line}`),
    ]);
    const fields: Fields = {
      title: onOneLine(row.title) || row.id,
      status: onOneLine(row.status) || "Not started",
      waitingOn: onOneLine(row.waiting_on ?? "") || null,
      threadUrl: row.thread_url?.trim() || null,
      parentId: row.parent_id,
      archived: row.archived,
    };
    const file = fileOf(fields, text);
    const his = hisSteps(file);

    // This runs once, and the columns are not read after it. A row that does not come out whole stops it all, and the server from before goes on.
    const whole = () =>
      isDeepStrictEqual(readFile(file, null), { fields, text: text.trim() ? text.replace(/^\n+/, "") : "" }) && open.every((line) => his.some((step) => onOneLine(step.text) === line));
    try {
      if (!whole()) throw new Error("Something of it is missing.");
    } catch (cause) {
      throw new Error(`The row ${row.id} does not come out of its file as it went in: ${(cause as Error).message}`, { cause });
    }

    const { planDone, planTotal } = splitDoc(file);
    await sql.query(
      `insert into docs (row_id, version, body, plan_done, plan_total, written_by, made) values ($1, $2, $3, $4, $5, 'Backboard', 'backboard')`,
      [row.id, (row.version ?? 0) + 1, file, planDone, planTotal],
    );
    await sql.query(`update rows set asks = $2::jsonb where id = $1`, [row.id, JSON.stringify(his)]);
  }
}
