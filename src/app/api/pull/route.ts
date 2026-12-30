import { currentUser } from "@/lib/auth";
import { parsePr, type PrName } from "@/lib/chain";
import { getDb } from "@/lib/db";
import { GitHubError, githubFromEnv } from "@/lib/github";
import { pullCard } from "@/lib/pull-card";
import { UserError } from "@/lib/user-error";

// What the card over a link to a pull request says, asked for when the pointer rests on one
// (components/pull-tip.tsx): /api/pull?pr=owner/repo%23123. What goes wrong comes back in words
// for the card.

export const dynamic = "force-dynamic";

const no = (problem: string, status: number) => Response.json({ problem }, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request) {
  if (!(await currentUser())) return no("Sign in first.", 401);
  let name: PrName;
  try {
    name = parsePr(new URL(request.url).searchParams.get("pr") ?? "");
  } catch (error) {
    if (error instanceof UserError) return no(error.message, 400);
    throw error;
  }
  try {
    const card = await pullCard(await getDb(), githubFromEnv(), name);
    if (card === null) return no("There is no such pull request, or Backboard cannot see it.", 404);
    if (card === "no token") return no("Backboard cannot read GitHub until BACKBOARD_GITHUB_TOKEN is set on the server.", 503);
    return Response.json(card, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    console.error("backboard: a pull request could not be read for its card", error.message);
    return no("GitHub could not be read just now.", 502);
  }
}
