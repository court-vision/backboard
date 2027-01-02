import type { Sql } from "./db";
import { rowsToFiles } from "./rows-to-files";

/**
 * Schema changes, applied in order the first time a server process touches the
 * database (see `migrate` in db.ts). Each entry runs once and is then recorded
 * in `schema_migrations`. Add new entries at the end; never edit one that has
 * shipped. One statement per string, because not every driver accepts several.
 * What takes more than SQL is a function.
 */
export type Migration = { name: string; statements: (string | ((sql: Sql) => Promise<void>))[] };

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
  {
    name: "0002_chain",
    statements: [
      // A row's merge chain: a small graph of steps. A thread declares the
      // steps through the connector. The owner starts the chain from the
      // screen, and that start is recorded on the row.
      `alter table rows add column chain_started_at timestamptz`,
      `alter table rows add column chain_started_by text`,
      // One step merges one pull request. `after` names the steps it waits
      // for, `ready` the checks that must pass before the merge, and `done`
      // the checks that must pass after it. The rest is what Backboard last
      // read from GitHub and where the step stands. `seq` changes on every
      // write, so a writer that read an older state can tell and read again.
      // Its values come from one sequence and are never used twice, not even
      // by the step that replaces a step when the chain is declared again:
      // a writer that read the old step can never write the new one.
      `create sequence chain_step_seq`,
      `create table chain_steps (
         row_id      text not null references rows (id) on delete cascade,
         key         text not null,
         position    integer not null,
         repo        text not null,
         pr          integer not null,
         after       jsonb not null default '[]'::jsonb,
         ready       jsonb not null default '[]'::jsonb,
         done        jsonb not null default '[]'::jsonb,
         method      text not null default 'merge',
         state       text not null default 'pending',
         note        text,
         checks      jsonb not null default '[]'::jsonb,
         head_sha    text,
         merge_sha   text,
         checked_at  timestamptz,
         seq         bigint not null default nextval('chain_step_seq'),
         primary key (row_id, key)
       )`,
      `create index chain_steps_repo_pr on chain_steps (lower(repo), pr)`,
    ],
  },
  {
    name: "0003_chain_step_words",
    statements: [
      // Words for the owner, who reads a chain without opening GitHub. `plan`
      // is a thread's: the plan step the pull request belongs to. `title` and
      // `summary` are the pull request's own, as GitHub gave them the last
      // time the step was read: its title, and the first paragraph of its
      // description.
      `alter table chain_steps add column plan text`,
      `alter table chain_steps add column title text`,
      `alter table chain_steps add column summary text`,
    ],
  },
  {
    name: "0004_owner_moves",
    statements: [
      // What the owner did to a row from the screen, kept apart from what
      // threads write so that it can be shown as his and undone. `owner_mark`
      // is his mark on the row's status (he marked it Done), with what the row
      // said before. `owner_ticked` lists the on_you lines he ticked off: a
      // line in it stays off on_you whatever a thread sends.
      `alter table rows add column owner_mark jsonb`,
      `alter table rows add column owner_ticked jsonb not null default '[]'::jsonb`,
    ],
  },
  {
    name: "0005_pull_facts",
    statements: [
      // What the screen says of a step's pull request beside its checks: its
      // size, each check on its last commit, and who reviewed it with how
      // many of their threads are open. GitHub's, like its title and summary,
      // and read with them. Null until GitHub has been read since this column.
      `alter table chain_steps add column facts jsonb`,
    ],
  },
  {
    name: "0006_deploy_due",
    statements: [
      // When a merged step's deploy will have been silent for too long. It is
      // kept so that a process that takes over knows when to look. Null on a
      // step that waits for no deploy.
      `alter table chain_steps add column due_at timestamptz`,
    ],
  },
  {
    name: "0007_images",
    statements: [
      // The images docs show. One is stored once, under an id made from its
      // bytes, so what an id names never changes. No row owns an image: a doc
      // names the ones it shows, and an earlier version of it may name others.
      `create table images (
         id        text primary key,
         type      text not null,
         width     integer not null,
         height    integer not null,
         bytes     integer not null,
         data      bytea not null,
         added_at  timestamptz not null default now(),
         added_by  text
       )`,
      // An image is compressed as it is, so Postgres is told not to try. That
      // also lets it read one piece of an image without reading the rest.
      `alter table images alter column data set storage external`,
    ],
  },
  {
    name: "0008_chain_waits",
    statements: [
      // A wait is a step of a chain that merges nothing: it tells the owner to
      // hold off until something is so, and why. It is kept apart from the
      // steps that merge, so nothing that merges can be held by one. What it
      // is for is a time (`from_at`), another row's chain (`on_row`, and when
      // that was done), an event in words (and when a thread said that it had
      // happened), or more than one of them. `position` counts with the steps'.
      `create table chain_waits (
         row_id          text not null references rows (id) on delete cascade,
         key             text not null,
         position        integer not null,
         after           jsonb not null default '[]'::jsonb,
         why             text not null,
         from_at         timestamptz,
         on_row          text references rows (id) on delete cascade,
         on_row_done_at  timestamptz,
         event           text,
         event_at        timestamptz,
         primary key (row_id, key)
       )`,
      `create index chain_waits_on_row on chain_waits (on_row)`,
      // The waits a step comes after. Its own \`after\` names only the pull
      // requests before it, on the far side of a wait too.
      `alter table chain_steps add column waits jsonb not null default '[]'::jsonb`,
    ],
  },
  {
    name: "0009_chain_needs",
    statements: [
      // Which checks of a step's pull request cannot pass before another step
      // of the chain is done, and why. A thread's words, like `plan`.
      `alter table chain_steps add column needs jsonb not null default '[]'::jsonb`,
      // The checks Backboard had run again once that step was done: which red
      // run, on which commit, and when. A later report goes by it, so that one
      // red is not run again twice.
      `alter table chain_steps add column reruns jsonb not null default '[]'::jsonb`,
    ],
  },
  {
    name: "0010_chain_reviews",
    statements: [
      // The reviews a step's pull request needs before it is merged, each as
      // who can give it and why. An empty list says that it needs none, and
      // null that nobody has said: the step is from before there was a way to.
      `alter table chain_steps add column reviews jsonb`,
      // When the owner chose to go ahead past the reviews as they stood.
      `alter table rows add column chain_waived_at timestamptz`,
      // One reviewer could be named among the ready checks. That is said here now.
      `update chain_steps set
         reviews = (select jsonb_agg(jsonb_build_object('anyOf', jsonb_build_array(substr(one, 10)), 'why', null) order by nr)
                      from jsonb_array_elements_text(ready) with ordinality as list(one, nr) where one like 'reviewed:%'),
         ready = (select coalesce(jsonb_agg(one order by nr), '[]'::jsonb)
                    from jsonb_array_elements_text(ready) with ordinality as list(one, nr) where one not like 'reviewed:%')
       where exists (select 1 from jsonb_array_elements_text(ready) as list(one) where one like 'reviewed:%')`,
    ],
  },
  {
    name: "0011_chain_unread",
    statements: [
      // Set while GitHub could not be read for a step since a report on it came
      // in: since when, when it is asked again, and whether its limit was used
      // up. Null once it was read. It is kept so that a process that takes over
      // knows when to look.
      `alter table chain_steps add column unread jsonb`,
    ],
  },
  {
    name: "0012_rows_are_files",
    statements: [
      // From here on a row is its file: the newest body in docs opens with the
      // row's fields, and what is on the owner is the open steps of its plan
      // that are his. The columns of rows are an index of the newest file.
      // `asks` is its steps on the owner, as plan.ts reads them.
      `alter table rows add column asks jsonb`,
      // How a version was made: "thread", "owner" (saved from the screen),
      // "undo" (the owner took back what he had saved), or "backboard".
      `alter table docs add column made text`,
      `update docs set made = 'thread'`,
      `alter table docs alter column made set not null`,
      // These two are read here for the last time. They keep what they held.
      `alter table rows rename column owner_mark to old_owner_mark`,
      `alter table rows rename column owner_ticked to old_owner_ticked`,
      rowsToFiles,
      // No default, so that a server from before this, which still runs for a
      // moment beside the new one, cannot write a row that has no file.
      // on_you stays for that moment too: that server's merge chains read it.
      `alter table rows alter column asks set not null`,
    ],
  },
  {
    name: "0013_design_docs",
    statements: [
      // The docs a row has beside its file. The newest file says what these
      // columns say, and they are kept for the lists to be read without the
      // files. A doc's id never changes, whichever row it belongs to.
      `create table design_docs (
         id          text primary key,
         row_id      text not null references rows (id) on delete cascade,
         title       text not null,
         about       text not null,
         archived    boolean not null,
         version     integer not null,
         created_at  timestamptz not null default now(),
         updated_at  timestamptz not null default now(),
         updated_by  text
       )`,
      `create index design_docs_row on design_docs (row_id)`,
      // Kept whole at every version, like a row's file.
      `create table design_doc_versions (
         doc_id      text not null references design_docs (id) on delete cascade,
         version     integer not null,
         body        text not null,
         written_at  timestamptz not null default now(),
         written_by  text,
         primary key (doc_id, version)
       )`,
    ],
  },
];
