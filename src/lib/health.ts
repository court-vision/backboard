import type { Db } from "./db";

const NO_STORE = { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" };

/**
 * What the host's health check gets: 200 once this process has reached its database and brought
 * the schema up to date, 503 until then. A host that holds a new deployment back until it gets a
 * 200 therefore never hands the site to a container that is still starting, cannot reach its
 * database or cannot apply a migration. The one that works keeps serving.
 *
 * `db` is getDb, which keeps its answer once it has succeeded. So after the first 200 this asks the
 * database nothing, and a database that drops out later does not make the app look dead to a host
 * that keeps checking and restarts what stops answering.
 *
 * Anyone can call this, so it says nothing but the two words. Why it is not ready goes to the log.
 */
export async function health(db: () => Promise<Db>): Promise<Response> {
  try {
    await db();
  } catch (error) {
    // One line: a host asks again every few seconds until it gets a 200.
    console.error("backboard health: not ready:", error instanceof Error ? error.message : String(error));
    return new Response("not ready", { status: 503, headers: NO_STORE });
  }
  return new Response("ok", { headers: NO_STORE });
}
