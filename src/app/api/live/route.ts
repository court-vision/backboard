import { currentUser } from "@/lib/auth";
import { follow, holdOpen, liveMark } from "@/lib/live";

// Tells an open screen when a merge chain moved (server-sent events). It carries only the row's id:
// the screen asks for its page again, so there is one place that says what a chain looks like.

export const dynamic = "force-dynamic";

/** How often a quiet connection says it is there, in milliseconds. Hosts cut one that says nothing for a minute or so. */
const STILL_HERE_MS = 25_000;

export async function GET(request: Request) {
  if (!(await currentUser())) return new Response("Sign in first.", { status: 401 });

  const encoder = new TextEncoder();
  let end = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      const unfollow = follow((rowId) => send(`event: chain\ndata: ${rowId}\n\n`));
      const beat = setInterval(() => send(": still here\n\n"), STILL_HERE_MS);
      const letGo = holdOpen(() => end());
      end = () => {
        unfollow();
        letGo();
        clearInterval(beat);
        // The browser may have closed it first, and closing a stream twice throws.
        try {
          controller.close();
        } catch {}
      };
      request.signal.addEventListener("abort", end);
      send(`event: mark\ndata: ${liveMark()}\n\n`);
    },
    cancel() {
      end();
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      // no-transform keeps anything on the way from holding the lines back to compress them.
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
      // The browser would otherwise ask again on the same line, and keep a process alive that was asked to stop.
      connection: "close",
    },
  });
}
