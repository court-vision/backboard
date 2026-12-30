import { readAsk } from "./asks";
import type { Sql } from "./db";
import { ITEM, planLines, splitDoc } from "./doc";
import { fileOf } from "./front-matter";
import { hisSteps, planSteps } from "./plan";

/**
 * Part of migration 0012. Until then a row's fields and the lines on the owner stood in columns,
 * beside its doc. This writes them into a new version of the doc, and changes nothing else: the
 * lines on the owner become steps of the plan, the ones he had ticked off as ticked steps.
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

/** The lines a merge chain had put on the owner. They are read off the chain now. */
const chains = (line: string) => line.startsWith("Merge chain: ");

/** Adds steps to a doc's plan: after the steps that stand right under its heading, or as a plan of its own. */
export function withSteps(text: string, steps: string[]): string {
  if (steps.length === 0) return text;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const plan = planLines(lines);
  if (!plan) {
    const own = `## Plan\n${steps.join("\n")}`;
    // Before a heading it is a section of its own. Before anything else it would take that in, so there it goes last.
    if (text.trim() === "") return own;
    return /^#{1,2}\s/.test(text.trimStart()) ? `${own}\n\n${text.trimStart()}` : `${text.trimEnd()}\n\n${own}`;
  }
  const part = lines.slice(plan.from, plan.to).findIndex((line, index) => !plan.code[plan.from + index] && /^ {0,3}#{1,6}\s/.test(line));
  let end = part === -1 ? plan.to : plan.from + part;
  while (end > plan.from && lines[end - 1].trim() === "") end -= 1;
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
    // A thread may have kept a line in its plan too, in the same words.
    const there = planSteps(row.body ?? "").map((step) => step.text);
    const isNew = (line: string) => !chains(line) && !there.includes(line);
    const open = list(row.on_you).map(String).filter(isNew);
    const ticked = list(row.old_owner_ticked).map((entry) => (entry as { line: string }).line).filter((line) => isNew(line) && !open.includes(line));
    const text = withSteps(row.body ?? "", [
      ...ticked.map((line) => `- [x] ${line}`),
      // Without a word that says what it asks, a step is not on him, and this line was.
      ...open.map((line) => `- [ ] ${readAsk(line).kind ? line : `Decide: ${line}`}`),
    ]);
    const file = fileOf(
      { title: row.title, status: row.status, waitingOn: row.waiting_on, threadUrl: row.thread_url, parentId: row.parent_id, archived: row.archived },
      text,
    );
    const { planDone, planTotal } = splitDoc(file);
    await sql.query(
      `insert into docs (row_id, version, body, plan_done, plan_total, written_by, made) values ($1, $2, $3, $4, $5, 'Backboard', 'backboard')`,
      [row.id, (row.version ?? 0) + 1, file, planDone, planTotal],
    );
    await sql.query(`update rows set asks = $2::jsonb where id = $1`, [row.id, JSON.stringify(hisSteps(file))]);
  }
}
