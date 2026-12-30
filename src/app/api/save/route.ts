import { z } from "zod";

import { currentUser, fromAnotherSite } from "@/lib/auth";
import { bodyWithin } from "@/lib/body";
import { getDb } from "@/lib/db";
import { baseUrl } from "@/lib/github-oauth";
import { MAX_NOTE, MAX_STEPS_SAVED, type SaveAnswer } from "@/lib/saving";
import { innerFirst, readRow, saveSteps } from "@/lib/store";
import { UserError } from "@/lib/user-error";

// The owner's Save: what he ticked and wrote on his steps, on one row or on several. Each row it
// touches gets one new version of its file. See saveSteps in lib/store.

export const dynamic = "force-dynamic";

const MAX_BYTES = 1_000_000;
const Step = z.object({ key: z.string().min(1), done: z.boolean(), note: z.string().max(MAX_NOTE), seen: z.string() });
const Asked = z.object({ zone: z.string(), rows: z.array(z.object({ row: z.string(), steps: z.array(Step).min(1).max(MAX_STEPS_SAVED) })).max(MAX_STEPS_SAVED) });

/** The day it is now where he is, which his notes are signed with. */
function dayIn(zone: string): string {
  try {
    return new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return new Response("Sign in first.", { status: 401 });
  if (fromAnotherSite(request, baseUrl(request))) return new Response("This was not sent from Backboard.", { status: 403 });
  const body = await bodyWithin(request, MAX_BYTES);
  const asked = Asked.safeParse(body && parsed(body));
  if (!asked.success) return new Response("This is not a list of steps to save.", { status: 400 });

  const db = await getDb();
  const day = dayIn(asked.data.zone);
  const answer: SaveAnswer = { missed: [], finished: [], failed: [] };
  for (const { row, steps } of await innerFirst(db, asked.data.rows)) {
    try {
      const saved = await saveSteps(db, { row, changes: steps, by: user.login, day });
      answer.missed.push(...saved.missed.map(({ key, note }) => ({ row, title: saved.row.title, key, note })));
      if (saved.finished) answer.finished.push(saved.row.title);
    } catch (error) {
      const gone = error instanceof UserError && !(await readRow(db, row).catch(() => null));
      if (gone) {
        answer.missed.push(...steps.map(({ key, note }) => ({ row, title: row, key, note })));
        continue;
      }
      // The other rows are saved all the same, and this one's changes stay on his screen.
      console.error(`backboard: saving the owner's steps on ${row} failed`, error);
      answer.failed.push({ row, why: error instanceof UserError ? error.message : null });
    }
  }
  return Response.json(answer, { headers: { "cache-control": "no-store" } });
}

function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
