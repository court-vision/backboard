import { Pool } from "pg";

import { MIGRATIONS } from "./migrations";

/** The one thing the rest of the code needs from a database. */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Sql {
  /** Runs `fn` in one transaction: all of it lands, or none of it. */
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
}

/** Something the person setting Backboard up has to fix, not a bug. */
export class ConfigError extends Error {}

export function pgDb(pool: Pool): Db {
  return {
    async query<T>(text: string, params?: unknown[]) {
      const result = await pool.query(text, params);
      return result.rows as T[];
    },
    async tx<T>(fn: (sql: Sql) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const out = await fn({
          async query<R>(text: string, params?: unknown[]) {
            const result = await client.query(text, params);
            return result.rows as R[];
          },
        });
        await client.query("commit");
        return out;
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

// Any constant works; it only has to be the same in every process.
const MIGRATION_LOCK = 727274001;

/** Applies every migration that has not run yet. Safe to call from many processes at once. */
export async function migrate(db: Db): Promise<void> {
  await db.tx(async (sql) => {
    await sql.query("select pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await sql.query(
      `create table if not exists schema_migrations (
         name       text primary key,
         applied_at timestamptz not null default now()
       )`,
    );
    const applied = new Set(
      (await sql.query<{ name: string }>("select name from schema_migrations")).map((r) => r.name),
    );
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.name)) continue;
      for (const statement of migration.statements) await sql.query(statement);
      await sql.query("insert into schema_migrations (name) values ($1)", [migration.name]);
    }
  });
}

// One pool per server process. `globalThis` keeps it across hot reloads in dev.
const held = globalThis as typeof globalThis & { __backboardDb?: Promise<Db>; __backboardOnDb?: (db: Db) => Promise<void> };

/**
 * Runs `work` once, when the app has its database: now, or if that fails, when
 * a later request reaches it. Call it before anything else asks for the database.
 */
export function onDb(work: (db: Db) => Promise<void>): void {
  held.__backboardOnDb = work;
  getDb().catch((error) => console.error("backboard db: not reached at the start:", error instanceof Error ? error.message : String(error)));
}

/** The app's database, with the schema brought up to date on first use. */
export function getDb(): Promise<Db> {
  if (!held.__backboardDb) {
    const url = process.env.DATABASE_URL;
    if (!url) return Promise.reject(new ConfigError("DATABASE_URL is not set."));
    const pool = new Pool({ connectionString: url, max: 5 });
    // The database closing a connection nobody is using (a restart, say) is not this process's
    // error. Unheard, pg raises it as one. The pool drops that connection and opens another.
    pool.on("error", (error) => console.error("backboard db: an idle connection was closed:", error.message));
    const db = pgDb(pool);
    held.__backboardDb = migrate(db).then(
      () => {
        held.__backboardOnDb?.(db).catch((error) => console.error("backboard db: the work at the start failed:", error));
        held.__backboardOnDb = undefined;
        return db;
      },
      (error) => {
        // Let the next request try again instead of keeping a broken promise.
        held.__backboardDb = undefined;
        void pool.end().catch(() => undefined);
        throw error;
      },
    );
  }
  return held.__backboardDb;
}
