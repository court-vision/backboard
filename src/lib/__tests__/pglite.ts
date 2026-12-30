import { PGlite } from "@electric-sql/pglite";

import { migrate, type Db, type Sql } from "../db";

/**
 * Drops the looks that an earlier test left waiting (later.ts). Every test names its steps the same,
 * and the whole suite is one process, so one of those that comes due sets its own next look in the
 * place of the look that the test which runs by then is waiting for.
 */
function dropLooks() {
  const waiting = (globalThis as { __backboardLater?: Map<string, ReturnType<typeof setTimeout>> }).__backboardLater;
  for (const timer of waiting?.values() ?? []) clearTimeout(timer);
  waiting?.clear();
}

/** A fresh, empty Postgres in memory with the schema applied, and nothing left waiting from the last one. Tests only. */
export async function testDb(): Promise<Db> {
  dropLooks();
  const pg = new PGlite();
  const db: Db = {
    async query<T>(text: string, params?: unknown[]) {
      const result = await pg.query(text, params);
      return result.rows as T[];
    },
    async tx<T>(fn: (sql: Sql) => Promise<T>) {
      return (await pg.transaction(async (tx) =>
        fn({
          async query<R>(text: string, params?: unknown[]) {
            const result = await tx.query(text, params);
            return result.rows as R[];
          },
        }),
      )) as T;
    },
  };
  await migrate(db);
  return db;
}
