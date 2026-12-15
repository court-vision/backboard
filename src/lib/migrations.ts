/**
 * Schema changes, applied in order the first time a server process touches the
 * database (see `migrate` in db.ts). Each entry runs once and is then recorded
 * in `schema_migrations`. Add new entries at the end; never edit one that has
 * shipped. One statement per string, because not every driver accepts several.
 */
export type Migration = { name: string; statements: string[] };

export const MIGRATIONS: Migration[] = [
  {
    name: "0001_rows_and_docs",
    statements: [
      // A row is one piece of work. Everything on it is written by a thread
      // through the connector; nothing is derived.
      `create table rows (
         id          text primary key,
         parent_id   text references rows (id),
         title       text not null,
         status      text not null default 'Not started',
         waiting_on  text,
         on_you      jsonb not null default '[]'::jsonb,
         thread_url  text,
         position    double precision not null default 0,
         archived    boolean not null default false,
         created_at  timestamptz not null default now(),
         updated_at  timestamptz not null default now(),
         updated_by  text
       )`,
      `create index rows_parent_position on rows (parent_id, position)`,
      // A doc is kept whole at every version, so a bad write is never a loss.
      // The newest version is the row's doc. The plan counts are read from the
      // body when it is written, so the list of rows needs no bodies.
      `create table docs (
         row_id      text not null references rows (id) on delete cascade,
         version     integer not null,
         body        text not null,
         plan_done   integer not null default 0,
         plan_total  integer not null default 0,
         written_at  timestamptz not null default now(),
         written_by  text,
         primary key (row_id, version)
       )`,
    ],
  },
];
