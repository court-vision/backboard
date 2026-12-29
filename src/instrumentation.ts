/**
 * Runs once when the server starts, before its first request. The timers for
 * the steps GitHub is to be asked about lived in the process before this one,
 * so they are set again from the table.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ onDb }, { githubFromEnv }, { watchSteps }, { later }] = await Promise.all([
    import("@/lib/db"),
    import("@/lib/github"),
    import("@/lib/chain"),
    import("@/lib/later"),
  ]);
  const github = githubFromEnv();
  // With no token there is nobody to ask. `later` tries again if the database goes away in between.
  if (github) onDb((db) => later("the steps to look at again at the start", () => watchSteps(db, github), 0));
}
