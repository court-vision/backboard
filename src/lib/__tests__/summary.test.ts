import { describe, expect, test } from "bun:test";

import { MAX_SUMMARY, summaryOf } from "../summary";

describe("a pull request's summary, from its description", () => {
  test("is the first paragraph of prose, as plain words", () => {
    expect(summaryOf("Wemby's line shows his **chance to play**.\n\nMore below.")).toBe("Wemby's line shows his chance to play.");
    expect(
      summaryOf(
        '## What changes\n\n"Where work is tracked" in `CLAUDE.md` and `README.md` now points every session at\n[Backboard](https://backboard.courtvision.dev), in place of the hub doc.\n\n- Before working, a session finds its row.',
      ),
    ).toBe('"Where work is tracked" in CLAUDE.md and README.md now points every session at Backboard, in place of the hub doc.');
  });

  test("skips what comes before it: comments, headings, a note in italics, pictures, quotes, tables, rules and code", () => {
    const description = [
      '<!-- claude-projects-attribution: {"github_login":"someone"} -->',
      "_Requested by **James** · [project thread](https://claude.ai/code/project/x?thread=y)_",
      "",
      "![a badge](https://img.shields.io/badge/x-y-green)",
      "",
      "> [!NOTE]",
      "> Read this first.",
      "",
      "---",
      "",
      "| a | b |",
      "| - | - |",
      "",
      "```ts",
      "const notTheSummary = true;",
      "```",
      "",
      "## What",
      "`POST /v1/games/chance`: the home side's chance to win a game at each score snapshot. See <https://example.com/a.b>.",
      "",
      "## Why",
      "",
      "Because.",
    ].join("\r\n");
    expect(summaryOf(description)).toBe(
      "POST /v1/games/chance: the home side's chance to win a game at each score snapshot. See https://example.com/a.b.",
    );
  });

  test("a list that comes first gives its first item", () => {
    expect(summaryOf("## Changes\n\n- [x] Adds the `home_win_chance` field\n  to every snapshot.\n- Tests.")).toBe(
      "Adds the home_win_chance field to every snapshot.",
    );
    expect(summaryOf("1. First thing.\n2. Second thing.")).toBe("First thing.");
  });

  test("names with underscores and stars in formulas are left alone", () => {
    expect(summaryOf("Sets `API_WORKERS` to 2 and MALLOC_ARENA_MAX to 2, so 2 * 2 = 4.")).toBe(
      "Sets API_WORKERS to 2 and MALLOC_ARENA_MAX to 2, so 2 * 2 = 4.",
    );
    expect(summaryOf("An *italic* word and an _underlined_ one.")).toBe("An italic word and an underlined one.");
  });

  test("a blurb of several sentences is shown whole", () => {
    const blurb =
      "Wemby's row on the Week desk now shows his chance to play tonight. It comes from the same status the late scratch alerts use, so the two never disagree. Until now the row showed only his injury tag, and you had to open Scout to see how likely he was to sit.";
    expect(blurb.length).toBeGreaterThan(250);
    expect(summaryOf(`## What this does\n\n${blurb}\n\n## How\n\nDetails.`)).toBe(blurb);
  });

  test("only a paragraph that has run away is cut: at the last sentence that fits, or at a word, and it says so", () => {
    const sentence = "This sentence is exactly fifty characters long ok. ";
    expect(sentence.length).toBe(51);
    expect(summaryOf(sentence.repeat(11).trim())).toBe(sentence.repeat(11).trim());
    const out = summaryOf(sentence.repeat(15).trim())!;
    expect(out).toBe(`${sentence.repeat(11).trim()} …`);
    expect(out.length).toBeLessThanOrEqual(MAX_SUMMARY);
    // Decimals are not sentence ends.
    expect(summaryOf(`Memory fell from 1.11 GB to 0.52 GB. ${"x".repeat(MAX_SUMMARY)}`)).toBe("Memory fell from 1.11 GB to 0.52 GB. …");
    const noStop = summaryOf(`${"word ".repeat(200)}`)!;
    expect(noStop.endsWith("word…")).toBe(true);
    expect(noStop.length).toBeLessThanOrEqual(MAX_SUMMARY);
    expect(summaryOf("y".repeat(MAX_SUMMARY + 100))).toBe(`${"y".repeat(MAX_SUMMARY - 1)}…`);
  });

  test("a description with no prose has no summary", () => {
    for (const none of [null, undefined, "", "   \n\n", "## Only a heading", "<!-- only a comment -->", "---", "![only](a.png)", "_Requested by someone_", "```\ncode\n```"]) {
      expect(summaryOf(none)).toBeNull();
    }
    // A fence that never closes hides everything after it.
    expect(summaryOf("```\nnever closed\n\nNot prose.")).toBeNull();
  });
});
