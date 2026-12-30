import { NextResponse } from "next/server";

import { currentUser, fromAnotherSite } from "@/lib/auth";
import { advance, startChain, stopChain } from "@/lib/chain";
import { getDb } from "@/lib/db";
import { githubFromEnv, LIMIT_WORDS } from "@/lib/github";
import { baseUrl } from "@/lib/github-oauth";
import { UserError } from "@/lib/user-error";
import { viewFrom, viewParams } from "@/lib/view";

// The screen's four buttons on a row's merge chain: start it, start it past the reviews, stop it, or read GitHub again.
// The owner's moves on the row itself are in ../row.
//
// The screen sends a press from the page and asks for JSON: what went wrong, if anything. It draws
// the chain again itself. A form that posted without the page's code is sent back to the row.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Which line the screen shows when GitHub could not be read. A token GitHub refuses gets its own, because only the owner can fix it. */
function problemOf(errors: string[]): string {
  if (errors.some((error) => error.includes(LIMIT_WORDS))) return "limit";
  if (errors.some((error) => error.includes("GitHub answered 401"))) return "bad-token";
  if (errors.some((error) => error.includes("GitHub answered 403"))) return "forbidden";
  return "unread";
}

export async function POST(request: Request) {
  const base = baseUrl(request);
  const fromPage = (request.headers.get("accept") ?? "").includes("application/json");
  const user = await currentUser();
  if (!user) return fromPage ? new Response("Sign in first.", { status: 401 }) : NextResponse.redirect(`${base}/sign-in`, 303);
  if (fromAnotherSite(request, base)) return new Response("This form was not sent from Backboard.", { status: 403 });

  const form = await request.formData();
  const row = String(form.get("row") ?? "");
  const action = String(form.get("do") ?? "");
  const back = (problem?: string) => {
    if (fromPage) return NextResponse.json({ problem });
    // The list stays as it was: narrowed or not, and with his search.
    const query = viewParams(viewFrom((name) => form.get(name)));
    if (problem) query.set("chain", problem);
    return NextResponse.redirect(`${base}/r/${encodeURIComponent(row)}${query.size ? `?${query}` : ""}`, 303);
  };
  if (!row) return NextResponse.redirect(`${base}/`, 303);

  const db = await getDb();
  try {
    if (action === "stop") {
      await stopChain(db, row);
      return back();
    }
    const github = githubFromEnv();
    if (!github) return back("no-token");
    if (action === "start" || action === "waive") await startChain(db, row, user.login, { waive: action === "waive" });
    else if (action !== "check") return back();
    const result = await advance(db, github, row);
    return back(result.errors.length ? problemOf(result.errors) : undefined);
  } catch (error) {
    if (error instanceof UserError) return back("gone");
    throw error;
  }
}
