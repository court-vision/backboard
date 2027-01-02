import { bytesWithin } from "@/lib/body";
import { getDb } from "@/lib/db";
import { MAX_SENT_BYTES, sendDesignDoc } from "@/lib/design-docs";
import { readPass } from "@/lib/pass";
import { shownReports } from "@/lib/reports";
import { MAX_DOC_BYTES } from "@/lib/store";
import { UserError } from "@/lib/user-error";
import { docPath } from "@/lib/view";

// Where a thread's shell sends a design doc, new or changed, with the pass the connector's doc call
// gave it. Which doc it is, and which version it changes, is in the file (lib/design-docs).

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function POST(request: Request) {
  const pass = readPass("doc", request);
  if (!pass) return json({ error: "The pass is missing or has ended. Call doc on the Backboard connector for a new one." }, 401);
  const data = await bytesWithin(request, MAX_SENT_BYTES);
  if (data === null) return json({ error: `That is over the ${MAX_DOC_BYTES / 1000} KB a doc may be. Make two of it.` }, 413);
  try {
    const db = await getDb();
    const file = asText(data);
    const { doc, made } = await sendDesignDoc(db, file, pass.by);
    // The reports name lines, and the thread looks them up in the file it sent.
    const says = [made ? "Made." : "Saved.", ...(await shownReports(db, file))].join(" ");
    return json({ doc: doc.id, version: doc.version, row: doc.rowId, address: docPath(doc.id), says });
  } catch (error) {
    if (error instanceof UserError) return json({ error: error.message }, 400);
    throw error;
  }
}

/** The bytes as text. Bytes that are not text would be kept as something else than was sent, so they are refused. */
function asText(data: Buffer): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    if (!text.includes("\0")) return text;
  } catch {
    // Not UTF-8.
  }
  throw new UserError("That is not a text file. A doc is markdown, in UTF-8.");
}
