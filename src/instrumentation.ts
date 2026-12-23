/**
 * Runs once when the server starts, before its first request. The timers for
 * deploys that are not finished lived in the process before this one, so they
 * are set again from the table.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ onDb }, { githubFromEnv }, { watchDeploys }] = await Promise.all([import("@/lib/db"), import("@/lib/github"), import("@/lib/chain")]);
  const github = githubFromEnv();
  if (github) onDb((db) => watchDeploys(db, github)); // with no token there is nobody to ask
}
