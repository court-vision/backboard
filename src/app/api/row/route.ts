import { NextResponse } from "next/server";

import { currentUser, fromAnotherSite } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { baseUrl } from "@/lib/github-oauth";
import { ownerMove, UserError, type OwnerMove } from "@/lib/store";
import { tickedMark } from "@/lib/ticked";
import { viewFrom, viewParams } from "@/lib/view";

// The owner's moves on a row, from the screen: mark it Done or undo that, tick off a line that is
// on him or put it back. What each does, and why these four and no others, is at ownerMove.

export const dynamic = "force-dynamic";

function moveOf(action: string, line: string, seen: string): OwnerMove | null {
  // A mark closes everything on the row, so it has to say which state of the row it was made on.
  if (action === "done" && seen !== "") return { move: action, seen };
  if (action === "not-done") return { move: action };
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
  // The list stays as it was: narrowed or not, and with his search.
  const query = viewParams(viewFrom((name) => form.get(name)));
  // A press on the open row leads back to it. One in the list of what is on him leaves open what was open beside the list.
  const beside = form.get("beside");
  const shown = typeof beside === "string" ? beside : row;
  const back = () => NextResponse.redirect(`${base}/${shown ? `r/${encodeURIComponent(shown)}` : ""}${query.size ? `?${query}` : ""}`, 303);
  if (!row) return back();

  const move = moveOf(String(form.get("do") ?? ""), String(form.get("line") ?? ""), String(form.get("seen") ?? ""));
  if (move) {
    try {
      const { stale, changed } = await ownerMove(await getDb(), { ...move, row, by: user.login });
      // The row changed after his page was drawn, so nothing was marked. The page says so.
      if (stale) query.set("row", "changed");
      // The line is gone from the list, so the list says what was ticked, with a way to put it back.
      if (changed && move.move === "tick" && beside !== null) query.set("ticked", tickedMark(row, move.line));
    } catch (error) {
      // The row is gone. The page says so when it is drawn again.
      if (!(error instanceof UserError)) throw error;
    }
  }
  return back();
}
