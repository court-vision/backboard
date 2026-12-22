import { beforeAll, describe, expect, test } from "bun:test";

import { declareChain } from "../chain";
import type { Db } from "../db";
import { excerpt, parseQuery, stretches, type Query } from "../search";
import { search } from "../search-text";
import { ownerMove, setRow, writeDoc } from "../store";
import { testDb } from "./pglite";

const query = (text: string): Query => {
  const parsed = parseQuery(text);
  if (!parsed) throw new Error(`nothing to search for in ${text}`);
  return parsed;
};
const words = (text: string) => parseQuery(text)?.terms.map((term) => term.words);
/** What a search marks in a text. */
const marks = (typed: string, text: string) =>
  stretches(text, query(typed).terms)
    .filter((stretch) => stretch.hit)
    .map((stretch) => stretch.text);

describe("reading a search", () => {
  test("takes words apart, keeps a quoted phrase whole, and drops the marks of a sentence", () => {
    expect(words("diagram  library")).toEqual(["diagram", "library"]);
    expect(words('"merge chain" owner')).toEqual(["merge chain", "owner"]);
    expect(words("“merge chain”, (owner)?")).toEqual(["merge chain", "owner"]);
    expect(words("backend#226. .env #12")).toEqual(["backend#226", ".env", "#12"]);
  });

  test("leaves out words that say nothing, unless there is no other", () => {
    expect(words("what did we decide about the terminal")).toEqual(["decide", "terminal"]);
    expect(words("what is it")).toEqual(["what", "is", "it"]);
    expect(words('"is it"')).toEqual(["is it"]);
  });

  test("has nothing to look for in an empty search, one letter, or signs alone", () => {
    for (const text of ["", "   ", "x", "??", '""']) expect(parseQuery(text)).toBeNull();
  });

  test("the same word twice counts once, and a very long search is cut", () => {
    expect(words("Merge merge merged")).toEqual(["Merge"]);
    expect(parseQuery(Array.from({ length: 60 }, (_, i) => `word${i}`).join(" "))!.terms.length).toBe(12);
  });
});

describe("what a word finds", () => {
  test("a word finds its other endings, from the start of a word and to that word's end", () => {
    expect(marks("merge", "Merged, then merging; it emerged")).toEqual(["Merged", "merging"]);
    expect(marks("pricing", "the price of prices")).toEqual(["price", "prices"]);
    expect(marks("queries", "a query")).toEqual(["query"]);
    expect(marks("process", "processes proceed")).toEqual(["processes"]);
    expect(marks("James's", "James said")).toEqual(["James"]);
    // A short word keeps its ending: "news" does not find "new".
    expect(marks("news", "new news")).toEqual(["news"]);
  });

  test("names are found as they are written, whole or in part", () => {
    expect(marks("alert user", "set OPS_ALERT_USER_IDS=11")).toEqual(["ALERT", "USER"]);
    expect(marks("OPS_ALERT_USER_IDS", "set OPS_ALERT_USER_IDS=11")).toEqual(["OPS_ALERT_USER_IDS"]);
    expect(marks("cron-runner", "the cron runner and cron-runner")).toEqual(["cron runner", "cron-runner"]);
    expect(marks("c++ (v3)", "C++ and v3")).toEqual(["C++", "v3"]);
  });

  test("a number is not the start of a longer one", () => {
    expect(marks("backend#24", "backend#24, backend#244 and backend#24.")).toEqual(["backend#24", "backend#24"]);
    expect(marks("#244", "backend#244")).toEqual(["#244"]);
  });

  test("a phrase is found only with its words side by side", () => {
    expect(marks('"merge chain"', "the merge of a chain, a merge chain, merge\nchains")).toEqual(["merge chain", "merge\nchains"]);
  });

  test("two words that find the same place mark it once, and the text comes back whole", () => {
    const text = "Diagrams in docs: a diagram.";
    const found = stretches(text, query('diagram "diagrams in"').terms);
    expect(found.map((stretch) => stretch.text).join("")).toBe(text);
    expect(found.filter((stretch) => stretch.hit).map((stretch) => stretch.text)).toEqual(["Diagrams in", "diagram"]);
  });
});

describe("cutting a passage short", () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `filler${i}`).join(" ");

  test("a short text stays whole, and a long one is cut around the most words of the search", () => {
    const { terms } = query("diagram library");
    expect(excerpt("a diagram library", terms, 100)).toBe("a diagram library");
    const cut = excerpt(`one diagram ${filler(60)} the diagram library we picked ${filler(60)}`, terms, 100);
    expect(cut).toContain("the diagram library we picked");
    expect(cut.startsWith("… ") && cut.endsWith(" …")).toBe(true);
    expect(cut.length).toBeLessThan(110);
  });

  test("a match at either end keeps that end", () => {
    const { terms } = query("needle");
    expect(excerpt(`needle ${filler(60)}`, terms, 80).startsWith("needle filler0")).toBe(true);
    expect(excerpt(`${filler(60)} needle`, terms, 80).endsWith("needle")).toBe(true);
  });

  // Looking at every match again for every match takes minutes here, and the server answers nothing else meanwhile.
  test("a long passage with a word in it thousands of times is cut at once", () => {
    const text = `${"diagram ".repeat(200_000)}library`;
    expect(excerpt(text, query("diagram missing").terms, 100).startsWith("diagram diagram")).toBe(true);
    expect(excerpt(text, query("diagram library").terms, 100).endsWith("diagram library")).toBe(true);
  });

  test("one long word with nowhere to cut still gives something", () => {
    expect(excerpt("x".repeat(500), query("yy").terms, 80).length).toBeGreaterThan(1);
  });
});

describe("finding rows", () => {
  let db: Db;
  const found = async (typed: string) => search(db, query(typed));
  const ids = async (typed: string) => (await found(typed)).map((result) => result.row.id);

  beforeAll(async () => {
    db = await testDb();
    await setRow(db, { id: "backboard", title: "Backboard", status: "Done" });
    await writeDoc(db, { row: "backboard", body: "The screen.\n\n## Plan\n\n- [x] The merge chain\n- [ ] Search\n\n## Rules\n\nA diagram is a picture. Ask before adding a library.\n" });
    await setRow(db, { id: "d2", title: "Drawings in docs", parent: "backboard" });
    await writeDoc(db, { row: "d2", body: "An old version about Graphviz." });
    await writeDoc(db, {
      row: "d2",
      body: "## Rules\n\nJames picked a **diagram** library: [D2](https://d2lang.com/tour).\n\n## Options\n\n| Name | Why |\n| --- | --- |\n| Mermaid | known by more people |\n\n```d2\nthread -> connector\n```\n",
    });
    await setRow(db, { id: "flows", title: "Durable flows", status: "On you", waitingOn: "the first night in production", onYou: ["Go on step 3, or leave the pickups where they are?", "Look at the third draft"] });
    await ownerMove(db, { row: "flows", move: "tick", line: "Look at the third draft", by: "sam" });
    await declareChain(db, { row: "flows", steps: [{ pr: "acme/api#226" }] });
    await db.query(`update chain_steps set title = 'Due events', summary = 'Check-ins happen at their own times.'`);
    await setRow(db, { id: "parked", title: "Parked", archived: true });
    await setRow(db, { id: "under-parked", title: "A diagram of the league", parent: "parked" });
  }, 30_000);

  test("a phrase is not found across the end of one text and the start of the next", async () => {
    // The line is "Look at the third draft", and the title "Durable flows" stands beside the id "flows".
    expect(await ids('"third draft"')).toEqual(["flows"]);
    expect(await ids('"draft look"')).toEqual([]);
    expect(await ids('"flows flows"')).toEqual([]);
  });

  test("looks in the title, the doc, what is on the owner, what a row waits on and its pull requests", async () => {
    const place = async (typed: string): Promise<unknown[]> => {
      const [first, ...rest] = await found(typed);
      expect(rest).toEqual([]);
      return [first.row.id, first.passages[0]?.label, first.passages[0]?.place];
    };
    expect(await place("durable")).toEqual(["flows", undefined, undefined]);
    expect(await place("pickups")).toEqual(["flows", "On you", { part: "on-you", at: 0 }]);
    expect(await place("third draft")).toEqual(["flows", "Ticked off", { part: "ticked", at: 0 }]);
    expect(await place("first night")).toEqual(["flows", "Waiting on", { part: "waiting", at: 0 }]);
    expect(await place("api#226")).toEqual(["flows", "Pull request", { part: "step", at: 0 }]);
    expect(await place("check-ins")).toEqual(["flows", "Pull request", { part: "step", at: 0 }]);
    expect(await place('"merge chain"')).toEqual(["backboard", "Plan, done", { part: "plan", at: 1 }]);
    expect(await place("search")).toEqual(["backboard", "Plan, not done", { part: "plan", at: 2 }]);
    expect(await place("mermaid")).toEqual(["d2", "Options", { part: "doc", at: 9 }]);
    expect(await place("connector")).toEqual(["d2", "Options", { part: "doc", at: 11 }]);
    expect(await place("options")).toEqual(["d2", "Section", { part: "doc", at: 5 }]);
  });

  test("the rows with the words in one place come first, then the ones that have them apart", async () => {
    const results = await found("diagram library");
    expect(results.map((result) => result.row.id)).toEqual(["d2", "backboard"]);
    expect(results[0].above.map((row) => row.id)).toEqual(["backboard"]);
    expect(results[0].passages[0].text).toBe("James picked a diagram library: D2.");
  });

  test("the title and the heading above a piece count with it", async () => {
    const [first] = await found("backboard rules picture");
    expect(first.row.id).toBe("backboard");
    expect(first.missing).toEqual([]);
    expect(first.passages.map((passage) => passage.label)).toEqual(["Rules"]);
  });

  test("a place that is only in what the screen leaves out is shown as it was written", async () => {
    const [first] = await found("d2lang.com/tour");
    expect(first.passages[0].text).toContain("(https://d2lang.com/tour)");
  });

  test("archived rows, and the rows under them, are found last and said to be archived", async () => {
    const results = await found("diagram");
    expect(results.map((result) => [result.row.id, result.archived])).toEqual([
      ["d2", false],
      ["backboard", false],
      ["under-parked", true],
    ]);
  });

  test("when no row has every word, the closest ones say what they lack", async () => {
    const results = await found("mermaid diagram zebra");
    expect(results.map((result) => [result.row.id, result.missing])).toEqual([["d2", ["zebra"]]]);
    expect(await ids("zebra")).toEqual([]);
  });

  test("a row that says it in one place is not hidden by one that has every word apart", async () => {
    await setRow(db, { id: "long", title: "Long plan" });
    await writeDoc(db, { row: "long", body: "Mermaid swims.\n\nA known shore.\n\nSome people.\n\nThe tide." });
    try {
      expect((await found("mermaid known people tide")).map((result) => [result.row.id, result.missing])).toEqual([
        ["d2", ["tide"]],
        ["long", []],
      ]);
    } finally {
      await setRow(db, { row: "long", archived: true });
    }
  });

  test("only the newest version of a doc is searched", async () => {
    expect(await ids("graphviz")).toEqual([]);
  });
});
