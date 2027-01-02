import { getDb } from "@/lib/db";
import { fetchedFile, readDesignDoc } from "@/lib/design-docs";
import { readPass } from "@/lib/pass";
import { UserError } from "@/lib/user-error";

// A design doc as the file a thread's shell changes and sends back. The owner reads it at /d/<id>.

export const dynamic = "force-dynamic";

const plain = (status: number, text: string) => new Response(text, { status, headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!readPass("doc", request)) return plain(401, "The pass is missing or has ended. Call doc on the Backboard connector for a new one.\n");
  const { id } = await params;
  try {
    return plain(200, fetchedFile(await readDesignDoc(await getDb(), id)));
  } catch (error) {
    if (error instanceof UserError) return plain(404, `${error.message}\n`);
    throw error;
  }
}
