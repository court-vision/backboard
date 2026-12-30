import { PGlite } from "@electric-sql/pglite";
import { describe, expect, test } from "bun:test";

import type { Sql } from "../db";
import { MIGRATIONS } from "../migrations";
import { withSteps } from "../rows-to-files";

const NAME = "0012_rows_are_files";

/** A database as it was before the migration, and the migration to run on it. */
async function before(): Promise<{ sql: Sql; run: () => Promise<void> }> {
  const pg = new PGlite();
  const sql: Sql = { query: async <T>(text: string, params?: unknown[]) => (await pg.query(text, params)).rows as T[] };
  const apply = async (names: (name: string) => boolean) => {
    for (const migration of MIGRATIONS.filter(({ name }) => names(name))) {
      for (const statement of migration.statements) await (typeof statement === "string" ? sql.query(statement) : statement(sql));
    }
  };
  await apply((name) => name < NAME);
  return { sql, run: () => apply((name) => name === NAME) };
}

describe("moving the rows into their files", () => {
  test("a new version of each doc gets the row's fields and what was on the owner, and nothing else changes", async () => {
    const { sql, run } = await before();
    await sql.query(
      `insert into rows (id, title, status, waiting_on, on_you, thread_url, updated_at, updated_by, owner_ticked)
       values ('desk', 'The desk', 'On you', 'his look', $1::jsonb, 'https://example.com/t', '2026-12-01T00:00:00Z', 'Build the desk', $2::jsonb)`,
      [
        JSON.stringify(["Press: set the token", "Try: the list in the dark", "Merge chain: acme/api#1 is blocked. CI: failed", "Pick a color"]),
        JSON.stringify([{ line: "Try: the list", at: "2026-12-01T00:00:00Z", by: "wemby" }, { line: "Press: set the token", at: "2026-12-01T00:00:00Z", by: "wemby" }]),
      ],
    );
    await sql.query(`insert into rows (id, parent_id, title, archived) values ('bare', 'desk', 'Nothing yet', true)`);
    const doc = "Lead.\n\n## Plan\n- [x] Build it\n- [ ] Try: the list in the dark\n- [ ] Ship it\n\n## Rules\nNone.";
    await sql.query(`insert into docs (row_id, version, body) values ('desk', 1, 'Old.'), ('desk', 2, $1)`, [doc]);
    await run();

    const docs = await sql.query<{ row_id: string; version: number; body: string; made: string; plan_done: number; plan_total: number }>(`select * from docs order by row_id, version`);
    expect(docs.map(({ row_id, version, made }) => [row_id, version, made])).toEqual([["bare", 1, "backboard"], ["desk", 1, "thread"], ["desk", 2, "thread"], ["desk", 3, "backboard"]]);
    expect(docs[2].body).toBe(doc);
    expect(docs[3].body).toBe(
      "---\ntitle: The desk\nstatus: On you\nwaiting_on: his look\nthread: https://example.com/t\nparent:\n---\n\nLead.\n\n## Plan\n- [x] Build it\n- [ ] Try: the list in the dark\n- [ ] Ship it\n- [x] Try: the list\n- [ ] Press: set the token\n- [ ] Decide: Pick a color\n\n## Rules\nNone.",
    );
    expect([docs[3].plan_done, docs[3].plan_total]).toEqual([2, 6]);
    expect(docs[0].body).toBe("---\ntitle: Nothing yet\nstatus: Not started\nwaiting_on:\nthread:\nparent: desk\narchived: true\n---\n");

    const [desk] = await sql.query<{ asks: { text: string }[]; updated_at: Date; updated_by: string; old_owner_ticked: unknown[] }>(`select * from rows where id = 'desk'`);
    expect(desk.asks.map((step) => step.text)).toEqual(["Try: the list in the dark", "Press: set the token", "Decide: Pick a color"]);
    expect([desk.updated_at.toISOString(), desk.updated_by]).toEqual(["2026-12-01T00:00:00.000Z", "Build the desk"]);
    expect(desk.old_owner_ticked).toHaveLength(2);
  });

  test("a server from before it cannot write a row or a doc beside it", async () => {
    const { sql, run } = await before();
    await sql.query(`insert into rows (id, title) values ('desk', 'The desk')`);
    await run();
    const old = [
      `insert into rows (id, title, on_you) values ('new', 'New', '[]'::jsonb)`,
      `insert into docs (row_id, version, body) values ('desk', 2, 'x')`,
      `update rows set status = 'Done', owner_mark = null where id = 'desk'`,
    ];
    for (const statement of old) await expect(sql.query(statement)).rejects.toThrow();
    // Its merge chains still can.
    await sql.query(`update rows set on_you = '[]'::jsonb where id = 'desk'`);
  });
});

describe("where the steps go", () => {
  const add = (text: string) => withSteps(text, ["- [ ] Try: it"]);

  test("after the steps right under the plan's heading, before any part of it", () => {
    expect(add("## Plan\n\n- [ ] a\n  - b\n\n### Later\n- [ ] c")).toBe("## Plan\n\n- [ ] a\n  - b\n- [ ] Try: it\n\n### Later\n- [ ] c");
    expect(add("## Plan\n- [ ] a\n\nThen we see.")).toBe("## Plan\n- [ ] a\n\nThen we see.\n\n- [ ] Try: it");
    expect(add("## Plan\n### First\n- [ ] a")).toBe("## Plan\n- [ ] Try: it\n\n### First\n- [ ] a");
    expect(add("## Plan")).toBe("## Plan\n- [ ] Try: it");
  });

  test("in a plan of their own when there is none, which takes nothing in that is not a step", () => {
    expect(add("")).toBe("## Plan\n- [ ] Try: it");
    expect(add("## Rules\nNone.")).toBe("## Plan\n- [ ] Try: it\n\n## Rules\nNone.");
    expect(add("Words first.\n\n## Rules\nNone.\n")).toBe("Words first.\n\n## Rules\nNone.\n\n## Plan\n- [ ] Try: it");
    expect(withSteps("Words.", [])).toBe("Words.");
  });
});
