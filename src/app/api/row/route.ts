import { NextResponse } from "next/server";

import { currentUser, fromAnotherSite } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { baseUrl } from "@/lib/github-oauth";
import { ownerMove } from "@/lib/store";
import { UserError } from "@/lib/user-error";
import { viewFrom, viewParams } from "@/lib/view";

// The owner's moves on a whole row, from the screen: mark it Done, or take back what he saved last.
// What each does is at ownerMove. What he does with his steps is at /api/save.

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const base = baseUrl(request);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(`${base}/sign-in`, 303);
  if (fromAnotherSite(request, base)) return new Response("This form was not sent from Backboard.", { status: 403 });

  const form = await request.formData();
  const row = String(form.get("row") ?? "");
  const move = form.get("do");
  const seen = Number(form.get("seen"));
  // The list stays as it was: narrowed or not, and with his search.
  const query = viewParams(viewFrom((name) => form.get(name)));
  if (row && seen && (move === "done" || move === "undo")) {
    try {
      // The row changed after his page was drawn, so nothing was done. The page says so.
      if (!(await ownerMove(await getDb(), { row, move, seen, by: user.login }))) query.set("row", "changed");
    } catch (error) {
      // The row is gone. The page says so when it is drawn again.
      if (!(error instanceof UserError)) throw error;
    }
  }
  return NextResponse.redirect(`${base}/${row ? `r/${encodeURIComponent(row)}` : ""}${query.size ? `?${query}` : ""}`, 303);
}
