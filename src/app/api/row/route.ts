import { NextResponse } from "next/server";

import { currentUser, fromAnotherSite } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { baseUrl } from "@/lib/github-oauth";
import { ownerMove, UserError, type OwnerMove } from "@/lib/store";

// The owner's moves on a row, from the screen: mark it Done or undo that, tick off a line that is
// on him or put it back. What each does, and why these four and no others, is at ownerMove.

export const dynamic = "force-dynamic";

function moveOf(action: string, line: string): OwnerMove | null {
  if (action === "done" || action === "not-done") return { move: action };
  if ((action === "tick" || action === "untick") && line !== "") return { move: action, line };
  return null;
}

export async function POST(request: Request) {
  const base = baseUrl(request);
  const user = await currentUser();
  if (!user) return NextResponse.redirect(`${base}/sign-in`, 303);
  if (fromAnotherSite(request, base)) return new Response("This form was not sent from Backboard.", { status: 403 });

  const form = await request.formData();
  const row = String(form.get("row") ?? "");
  // The list stays as it was: all rows, or only those with something on the owner.
  const view = form.get("on") === "you" ? "?on=you" : "";
  if (!row) return NextResponse.redirect(`${base}/${view}`, 303);

  const move = moveOf(String(form.get("do") ?? ""), String(form.get("line") ?? ""));
  if (move) {
    try {
      await ownerMove(await getDb(), { ...move, row, by: user.login });
    } catch (error) {
      // The row is gone. The page says so when it is drawn again.
      if (!(error instanceof UserError)) throw error;
    }
  }
  return NextResponse.redirect(`${base}/r/${encodeURIComponent(row)}${view}`, 303);
}
