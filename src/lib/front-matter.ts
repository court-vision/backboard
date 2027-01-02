import { z } from "zod";

import { UserError } from "./user-error";

/**
 * A row is one markdown file. It opens with its fields, one to a line, between two lines of dashes:
 *
 *   ---
 *   title: The export button
 *   status: In review
 *   waiting_on:
 *   thread: https://claude.ai/code/...
 *   parent: web-app
 *   ---
 *
 * The rest of the file is the doc (doc.ts, and plan.ts for its plan). SCHEMA below is what may stand
 * between the dashes. A field's value is the rest of its line as it is written, so it needs no
 * quotes, and nothing in it has to be escaped. Quotes around all of it are not a part of it.
 *
 * A design doc is a file of the same form with fields of its own (design-docs.ts).
 */

export type Fields = {
  title: string;
  /** A word or two the thread sets. */
  status: string;
  /** While waiting: what for, and until when. */
  waitingOn: string | null;
  threadUrl: string | null;
  /** The id of the row this one sits under. */
  parentId: string | null;
  archived: boolean;
};

const MAX_LINE = 2_000;
export const oneLine = z.string().max(MAX_LINE, "is too long. Keep it to a line and put detail in the doc");
const orNothing = oneLine.transform((value) => value || null);

export const yesOrNo = z.enum(["", "true", "false"], "is true or false").transform((value) => value === "true");

const SCHEMA = z.strictObject({
  title: oneLine.min(1, "is empty, and a row needs one"),
  status: oneLine.min(1, "is empty. Use Not started when nothing has begun"),
  waiting_on: orNothing,
  thread: orNothing.refine((value) => value === null || /^https?:\/\//i.test(value), "has to be an http or https URL"),
  parent: orNothing,
  archived: yesOrNo,
});
type Raw = z.input<typeof SCHEMA>;
const EMPTY: Raw = { title: "", status: "", waiting_on: "", thread: "", parent: "", archived: "" };

const DASHES = /^---[ \t]*$/;
const FIELD = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*?))?[ \t]*$/;

/** A value without the quotes around it, one on each side. */
const unquoted = (value: string) => (/^("+)[^"]*\1$|^('+)[^']*\2$/.test(value) ? value.slice(1, -1).trim() : value);
/** A value as its line says it: quotes of its own around all of it need another pair, or reading would take them off. */
const asWritten = (value: string) => (unquoted(value) === value ? value : `${value[0]}${value}${value[0]}`);

/**
 * The two parts of a file: its fields as they are written, and the doc under them. Empty lines before
 * the fields are nothing. `raw` is null when the file does not open with fields, and then all of it is
 * doc: a line of dashes can also just be a line.
 */
function split(file: string): { raw: [string, string][] | null; text: string } {
  const body = file.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = body.replace(/^(?:[ \t]*\n)+/, "").split("\n");
  const end = DASHES.test(lines[0]) ? lines.findIndex((line, index) => index > 0 && DASHES.test(line)) : -1;
  const fields = lines.slice(1, Math.max(end, 1)).filter((line) => line.trim() !== "").map((line) => FIELD.exec(line));
  if (fields.length === 0 || fields.some((field) => field === null)) return { raw: null, text: body };
  return {
    raw: fields.map((field) => [field![1], unquoted(field![2] ?? "")]),
    text: lines.slice(end + 1).join("\n"),
  };
}

/** The doc of a file: everything under its fields. */
export const docOf = (file: string): string => split(file).text.replace(/^\n+/, "");

/** The fields a file opens with, each as its line has it, and the text under them. `raw` is null when it opens with none. */
export function openFile(file: string): { raw: Map<string, string> | null; text: string } {
  const { raw } = split(file);
  if (raw === null && /^\s*---[ \t]*\r?\n[ \t]*[A-Za-z_][\w-]*:/.test(file)) {
    throw new UserError("The fields at the top could not be read. They stand between two lines of ---, one to a line, each as its name, a colon, a space and its value, all on that line.");
  }
  const given = new Map<string, string>();
  for (const [name, value] of raw ?? []) {
    if (given.has(name)) throw new UserError(`The field ${name} is there twice.`);
    given.set(name, value);
  }
  return { raw: raw && given, text: docOf(file) };
}

/** The fields by their schema, or what is wrong with them in plain words. `what` is the thing that has them: "row". */
export function checkFields<S extends z.ZodObject>(schema: S, what: string, given: Record<string, string>): z.output<S> {
  const read = schema.safeParse(given);
  if (read.success) return read.data;
  // A misspelled name also leaves the field it was meant for out, so the name is what to say first.
  const unknown = read.error.issues.find((one) => one.code === "unrecognized_keys");
  if (unknown) throw new UserError(`A ${what} has no field ${unknown.keys.join(", ")}. Its fields are ${Object.keys(schema.shape).join(", ")}. Everything else goes in the doc under them.`);
  const [issue] = read.error.issues;
  throw new UserError(`The field ${issue.path.join(".")} ${issue.message}.`);
}

/**
 * Reads a file as a thread wrote it. A field with nothing after its name is cleared. One that is left
 * out keeps the value it has in `now`: a thread that forgot it did not mean to clear it. With `whole`
 * the file is known to have had every field, so one that is not there was taken out, and is cleared.
 * Without `now` the row is new, and only its title has to be said.
 */
export function readFile(file: string, now: Fields | null, { whole = false } = {}): { fields: Fields; text: string } {
  const { raw, text } = openFile(file);
  if (raw === null && now === null) {
    throw new UserError("A new row needs a title. Open its doc with its fields: a line of ---, then title: and the title, then another line of ---.");
  }
  const kept = now && !(whole && raw) ? written(now) : { ...EMPTY, status: now ? "" : "Not started" };
  const { title, status, waiting_on, thread, parent, archived } = checkFields(SCHEMA, "row", { ...kept, ...Object.fromEntries(raw ?? []) });
  return { fields: { title, status, waitingOn: waiting_on, threadUrl: thread, parentId: parent, archived }, text };
}

/** The fields of a version of a file, or null for a version from before a row's fields were in it. */
export function fieldsOf(file: string): Fields | null {
  try {
    return split(file).raw && readFile(file, null).fields;
  } catch {
    return null;
  }
}

const written = (fields: Fields): Raw => ({
  title: fields.title,
  status: fields.status,
  waiting_on: fields.waitingOn ?? "",
  thread: fields.threadUrl ?? "",
  parent: fields.parentId ?? "",
  archived: fields.archived ? "true" : "",
});

/** A file: its fields, one to a line, and the text under them. An empty field keeps its line, so that it is there to be filled in, but for `archived`. */
export function fileWith(fields: Record<string, string>, text: string): string {
  const lines = Object.entries(fields).flatMap(([name, value]) => (value ? [`${name}: ${asWritten(value)}`] : name === "archived" ? [] : [`${name}:`]));
  return `---\n${lines.join("\n")}\n---\n${text.trim() ? `\n${text.replace(/^\n+/, "")}` : ""}`;
}

/** The file of a row. */
export const fileOf = (fields: Fields, text: string): string => fileWith(written(fields), text);
