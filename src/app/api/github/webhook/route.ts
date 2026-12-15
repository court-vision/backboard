import { getDb } from "@/lib/db";
import { githubFromEnv } from "@/lib/github";
import { handleWebhook, webhookSecret } from "@/lib/webhook";

// Where GitHub reports to. Point a webhook of the organization (or of each repository) at this
// route, with the content type application/json and GITHUB_WEBHOOK_SECRET as its secret.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The events a chain listens to are a few hundred kilobytes at most. Anything far past that is not one of them.
const MAX_BODY_BYTES = 5_000_000;

export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return Response.json({ error: "The body is too large." }, { status: 413 });
  }
  const handled = await handleWebhook(
    {
      event: request.headers.get("x-github-event"),
      signature: request.headers.get("x-hub-signature-256"),
      body: await request.text(),
    },
    { secret: webhookSecret(), github: githubFromEnv(), getDb },
  );
  return Response.json(handled.body, { status: handled.status, headers: { "cache-control": "no-store" } });
}
