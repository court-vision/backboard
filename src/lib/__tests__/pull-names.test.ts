import { beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "@/components/markdown";
import type { Db } from "../db";
import { namePattern, repoNames } from "../pull-names";
import { testDb } from "./pglite";

const REPOS = repoNames(["acme/api", "acme/cv-core", "acme/web.app", "acme/site", "zeta/site"]);

/** What the text's links lead to, each with its words. */
async function links(text: string, repos = REPOS): Promise<string[]> {
  const html = renderToStaticMarkup(await Markdown({ children: text, repos }));
  return [...html.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map(([, href, words]) => `${words} > ${href.replace("https://github.com/", "")}`);
}

describe("a pull request that a doc names in plain text", () => {
  test("is a link with a card, and its words stay as they were written", async () => {
    const html = renderToStaticMarkup(await Markdown({ children: "It came with api#24, then went live.", repos: REPOS }));
    expect(html).toBe(
      '<div class="md" data-words="true"><p>It came with <a href="https://github.com/acme/api/pull/24" rel="noreferrer noopener" data-pull="acme/api#24">api#24</a>, then went live.</p></div>',
    );
  });

  test("is found wherever a thread writes it", async () => {
    const doc = ["## Plan", "- [x] The route: api#1 + cv-core#2 (v0.8.0)", "", "### After web.app#3", "**API#4** went first, then acme/api#5/cv-core#6 and `api#7`.", "", "| Step | PR |", "| --- | --- |", "| 1 | (api#8) |"].join("\n");
    expect(await links(doc)).toEqual([
      "api#1 > acme/api/pull/1",
      "cv-core#2 > acme/cv-core/pull/2",
      "web.app#3 > acme/web.app/pull/3",
      "API#4 > acme/api/pull/4",
      "acme/api#5 > acme/api/pull/5",
      "cv-core#6 > acme/cv-core/pull/6",
      "api#8 > acme/api/pull/8",
    ]);
  });

  test("is not a link when it is not clear which one is meant, or no chain has its repository", async () => {
    for (const text of ["#24", "see api #24", "other#24", "acme/other#24", "zeta/api#24", "x/acme/api#24", "my-api#24", "my.api#24", "api#24th", "api#0", "api#1234567890", "site#24"]) {
      expect(await links(text)).toEqual([]);
    }
    expect(await links("zeta/site#24")).toEqual(["zeta/site#24 > zeta/site/pull/24"]);
    expect(await links("api#24", repoNames([]))).toEqual([]);
  });

  test("stays as it is in a link of the doc's own and in code", async () => {
    expect(await links("[the api#24 change](https://example.com) and https://github.com/acme/api/pull/9#24")).toEqual([
      "the api#24 change > https://example.com",
      "https://github.com/acme/api/pull/9#24 > acme/api/pull/9#24",
    ]);
    expect(await links("[api#24][there]\n\n[there]: https://example.com")).toEqual(["api#24 > https://example.com"]);
    expect(await links("```\napi#24\n```\n\n    api#24\n\n`api#24`")).toEqual([]);
  });

  test("keeps the place a search result links to", async () => {
    const html = renderToStaticMarkup(await Markdown({ children: "api#24 is the one.", repos: REPOS, found: 1 }));
    expect(html).toMatch(/<p><span id="[^"]+"><\/span><a href="https:\/\/github\.com\/acme\/api\/pull\/24"/);
  });
});

describe("finding a pull request's name in the stored docs", () => {
  let db: Db;
  beforeAll(async () => {
    db = await testDb();
  });

  test("goes by the same rule as the links", async () => {
    const named = async (text: string, repo: string, pr: number) => {
      const pattern = namePattern({ repo, pr }, REPOS);
      if (pattern === null) return false;
      const [{ found }] = await db.query<{ found: boolean }>("select $1::text ~* $2 as found", [text, pattern]);
      return found;
    };
    const texts = ["api#24", "It came with API#24.", "(acme/api#24)", "cv-core#2/api#24", "web.app#24", "acme/site#24", "zeta/site#24", "site#24", "x/api#24", "my-api#24", "my.api#24", "api#240", "api#24th", "webXapp#24", "#24", "api\\#24", "web\\.app\\#24", "acme\\/site#24"];
    for (const text of texts) {
      const found = await links(text);
      for (const repo of ["acme/api", "acme/web.app", "acme/site", "zeta/site"]) {
        expect({ text, repo, named: await named(text, repo, 24) }).toEqual({ text, repo, named: found.some((link) => link.endsWith(`> ${repo}/pull/24`)) });
      }
    }
    expect(namePattern({ repo: "acme/other", pr: 24 }, REPOS)).toBeNull();
  });
});
