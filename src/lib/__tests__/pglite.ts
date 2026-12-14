import { PGlite } from "@electric-sql/pglite";

import { migrate, type Db, type Sql } from "../db";

/** A fresh, empty Postgres in memory with the schema applied. Tests only. */
export async function testDb(): Promise<Db> {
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
