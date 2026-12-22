import { describe, expect, test } from "bun:test";

import { docBlocks, docHeadings, splitDoc } from "../doc";

describe("splitDoc", () => {
  test("a doc with no fixed parts is all free text", () => {
    const parts = splitDoc("# Notes\n\nJust words.\n\n- [ ] not a plan line");
    expect(parts.plan).toBeNull();
    expect(parts.chain).toBeNull();
    expect(parts.planTotal).toBe(0);
    expect(parts.rest).toBe("# Notes\n\nJust words.\n\n- [ ] not a plan line");
  });

  test("the plan is the checklist under a Plan heading, and the bar counts its lines", () => {
    const parts = splitDoc(
      [
        "Lead paragraph.",
        "",
        "## Plan",
        "",
        "- [x] The event bus",
        "- [X] Chains become events",
        "- [ ] Pre-game per team",
        "  - [ ] a nested line counts too",
        "* [ ] star bullets work",
        "1. [x] and numbered ones",
        "- not a checkbox",
        "",
        "## Rules",
        "",
        "- [ ] a checkbox outside the plan is not counted",
      ].join("\n"),
    );
    expect(parts.planTotal).toBe(6);
    expect(parts.planDone).toBe(3);
    expect(parts.plan).toContain("- [x] The event bus");
    expect(parts.plan).not.toContain("Rules");
    expect(parts.rest).toBe("Lead paragraph.\n\n## Rules\n\n- [ ] a checkbox outside the plan is not counted");
  });

  test("a deeper heading stays inside the plan, the same level or above ends it", () => {
    const parts = splitDoc("## Plan\n- [ ] one\n### Later\n- [ ] two\n# Top\n- [ ] three");
    expect(parts.planTotal).toBe(2);
    expect(parts.plan).toContain("### Later");
    expect(parts.rest).toBe("# Top\n- [ ] three");
  });

  test("the heading is matched whatever its level, case or trailing colon", () => {
    expect(splitDoc("# PLAN:\n- [x] a").planDone).toBe(1);
    expect(splitDoc("#### plan ##\n- [ ] a").planTotal).toBe(1);
    expect(splitDoc("## Planning\n- [ ] a").plan).toBeNull();
  });

  test("the PR chain is taken out the same way", () => {
    const parts = splitDoc(
      "## PR chain\n\n1. https://github.com/acme/api/pull/226\n2. https://github.com/acme/web/pull/19\n\n## Plan\n- [x] a\n\nTail.",
    );
    expect(parts.chain).toBe("1. https://github.com/acme/api/pull/226\n2. https://github.com/acme/web/pull/19");
    expect(parts.planDone).toBe(1);
    expect(parts.plan).toBe("- [x] a\n\nTail.");
    expect(parts.rest).toBe("");
  });

  test("only the first Plan counts", () => {
    const parts = splitDoc("## Plan\n- [x] a\n## Plan\n- [ ] b");
    expect(parts.planTotal).toBe(1);
    expect(parts.rest).toBe("## Plan\n- [ ] b");
  });

  test("a heading or checkbox inside a code block is left alone", () => {
    const parts = splitDoc(
      ["Intro", "```md", "## Plan", "- [ ] sample", "```", "## Plan", "- [x] real", "~~~", "- [ ] in code", "## Not a heading", "~~~", "- [ ] after"].join("\n"),
    );
    expect(parts.planTotal).toBe(2);
    expect(parts.planDone).toBe(1);
    expect(parts.rest).toBe("Intro\n```md\n## Plan\n- [ ] sample\n```");
  });

  test("Windows line endings are handled", () => {
    const parts = splitDoc("## Plan\r\n- [x] a\r\n- [ ] b\r\n");
    expect(parts.planTotal).toBe(2);
    expect(parts.planDone).toBe(1);
  });
});

describe("docHeadings", () => {
  test("lists each heading with its line, its plain words and an id of its own", () => {
    const headings = docHeadings(
      ["Lead paragraph.", "", "## Rules", "", "- one", "", "### A **bold** point with `code`", "", "## [Step 2](https://example.com/x): the design", "", "## Rules"].join("\n"),
    );
    expect(headings).toEqual([
      { line: 3, level: 2, text: "Rules", id: "doc-rules" },
      { line: 7, level: 3, text: "A bold point with code", id: "doc-a-bold-point-with-code" },
      { line: 9, level: 2, text: "Step 2: the design", id: "doc-step-2-the-design" },
      { line: 11, level: 2, text: "Rules", id: "doc-rules-2" },
    ]);
  });

  test("a heading inside a code block is not a section, and a heading of signs alone still gets an id", () => {
    const headings = docHeadings(["```", "## not a heading", "```", "", "## ???", "", "~~~md", "# nor this", "~~~", "## After"].join("\n"));
    expect(headings.map((heading) => [heading.line, heading.text, heading.id])).toEqual([
      [5, "???", "doc-part"],
      [10, "After", "doc-after"],
    ]);
  });

  test("a heading that is numbered by its own words never shares an id with a repeated one", () => {
    const ids = (text: string) => docHeadings(text).map((heading) => heading.id);
    expect(ids("## Rules\n\n## Rules\n\n## Rules 2")).toEqual(["doc-rules", "doc-rules-2", "doc-rules-2-2"]);
    expect(ids("## Rules 2\n\n## Rules\n\n## Rules\n\n## Rules")).toEqual(["doc-rules-2", "doc-rules", "doc-rules-3", "doc-rules-4"]);
  });

  test("a doc without headings has none", () => {
    expect(docHeadings("Just words.\n\n- a list")).toEqual([]);
  });
});

describe("docBlocks", () => {
  test("gives each piece with its line, the heading it is under, and its plain words", () => {
    const blocks = docBlocks(
      [
        "A paragraph over",
        "two **lines**.",
        "",
        "## Rules",
        "- one [link](https://example.com)",
        "  still one",
        "- [x] ticked",
        "- [ ] open",
        "",
        "| Name | Why |",
        "| --- | --- |",
        "| `D2` | drawn |",
        "",
        "> quoted",
        "",
        "---",
        "```ts",
        "## not a heading",
        "",
        "- not an item",
        "```",
      ].join("\n"),
    );
    expect(blocks.map(({ line, section, ticked, text }) => [line, section, ticked, text])).toEqual([
      [1, null, null, "A paragraph over two lines."],
      [4, "Rules", null, "Rules"],
      [5, "Rules", null, "one link still one"],
      [7, "Rules", true, "ticked"],
      [8, "Rules", false, "open"],
      [10, "Rules", null, "Name · Why"],
      [12, "Rules", null, "D2 · drawn"],
      [14, "Rules", null, "quoted"],
      [17, "Rules", null, "## not a heading - not an item"],
    ]);
    expect(blocks.filter((block) => block.heading).map((block) => block.line)).toEqual([4]);
    expect(blocks[2].source).toBe("- one [link](https://example.com) still one");
  });

  test("a code block that is never closed runs to the end, and an empty doc has no pieces", () => {
    expect(docBlocks("words\n~~~\ncode\n\nmore").map((block) => block.text)).toEqual(["words", "code more"]);
    expect(docBlocks("\n\n")).toEqual([]);
  });
});
