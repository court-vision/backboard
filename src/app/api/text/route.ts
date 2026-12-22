import { currentUser, fromAnotherSite } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { baseUrl } from "@/lib/github-oauth";
import { textMark } from "@/lib/live";
import { searchText, textUpdates, type TextAnswer } from "@/lib/search-text";

// The text of every row, for the copy an open screen searches in (lib/text-copy). The screen says
// which text it has, by its stamps, and is sent only what is new.

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!(await currentUser())) return new Response("Sign in first.", { status: 401 });
  if (fromAnotherSite(request, baseUrl(request))) return new Response("This was not asked from Backboard.", { status: 403 });

  const asked = await request.json().catch(() => null);
  const have = typeof asked?.have === "object" ? asked.have : null;
  if (!have) return new Response("Say which text you have.", { status: 400 });

  const mark = textMark(); // taken before the rows are read: see lib/live
  const answer: TextAnswer = { mark, rows: textUpdates(await searchText(await getDb()), have) };
  return Response.json(answer, { headers: { "cache-control": "no-store" } });
}
