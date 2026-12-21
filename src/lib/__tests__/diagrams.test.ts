import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown } from "@/components/markdown";

import { DARK, draw, LIGHT, sourceProblems, svgSize, type Drawing } from "../d2";
import { diagramBlocks, diagramReport, WIDE } from "../diagrams";

/** The SVG inside a drawing's data URL. */
function svgOf(drawing: Drawing): string {
  if (!drawing.ok) throw new Error(`did not draw: ${JSON.stringify(drawing.problems)}`);
  return Buffer.from(drawing.src.replace("data:image/svg+xml;base64,", ""), "base64").toString("utf8");
}

describe("diagramBlocks", () => {
  test("finds each d2 fence and the line it opens on, and nothing else", () => {
    const doc = [
      "# Notes", // 1
      "", // 2
      "```d2", // 3
      "a -> b", // 4
      "```", // 5
      "", // 6
      "```ts", // 7
      "const a = 1;", // 8
      "```", // 9
      "", // 10
      "- a list", // 11
      "", // 12
      "  ```D2", // 13
      "  x -> y", // 14
      "  ```", // 15
      "", // 16
      "`d2` inline is not a diagram, nor is an indented block:", // 17
      "", // 18
      "    d2", // 19
    ].join("\n");
    expect(diagramBlocks(doc)).toEqual([
      { source: "a -> b", line: 3 },
      { source: "x -> y", line: 13 },
    ]);
  });

  test("a doc with no diagrams has none", () => {
    expect(diagramBlocks("Just words.\n\n```\nplain\n```")).toEqual([]);
  });
});

describe("sourceProblems", () => {
  test("reads D2's list of errors, with the line each is on", () => {
    const message = JSON.stringify([
      { range: "index,0:0:0-0:5:5", errmsg: "index:1:1: connection missing destination" },
      { range: "index,0:5:5-0:6:6", errmsg: "index:1:6: maps must be terminated with }" },
    ]);
    expect(sourceProblems(message)).toEqual([
      { line: 1, message: "connection missing destination" },
      { line: 1, message: "maps must be terminated with }" },
    ]);
  });

  test("keeps a message with no place as it is, and gives up on anything else", () => {
    expect(sourceProblems(JSON.stringify([{ errmsg: "something odd" }]))).toEqual([{ message: "something odd" }]);
    expect(sourceProblems("D2 instance has been disposed")).toBeNull();
    expect(sourceProblems("[]")).toBeNull();
    expect(sourceProblems(JSON.stringify([{ nope: 1 }]))).toBeNull();
  });
});

describe("svgSize", () => {
  test("is the outer viewBox, rounded up", () => {
    expect(svgSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 867.4 190"><svg viewBox="-9 -9 1 1"></svg></svg>')).toEqual({ width: 868, height: 190 });
    expect(svgSize("<svg></svg>")).toBeNull();
  });
});

// These draw with D2 itself, in its worker, as the server does.
describe("draw", () => {
  test("draws a diagram in the screen's look, light and dark, in Geist", async () => {
    const drawing = await draw("cron-runner -> data platform: pipelines\ndata platform -> db\ndb: Postgres {shape: cylinder}");
    expect(drawing.ok).toBe(true);
    if (!drawing.ok) return;
    expect(drawing.src.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(drawing.width).toBeGreaterThan(50);
    expect(drawing.height).toBeGreaterThan(50);
    const svg = svgOf(drawing).toLowerCase();
    expect(svg).toContain(String(LIGHT.n7).toLowerCase());
    expect(svg).toContain(String(LIGHT.b1).toLowerCase());
    expect(svg).toContain("prefers-color-scheme:dark");
    expect(svg).toContain(String(DARK.n7).toLowerCase());
    // The type is embedded, so the picture needs nothing from outside.
    expect(svg).toContain("@font-face");
    expect(svg).not.toContain("<script");
    expect(svg.startsWith("<?xml")).toBe(false);
  }, 30_000);

  test("says what is wrong with a source D2 refuses, by line", async () => {
    const drawing = await draw("a -> b\nc -> ");
    expect(drawing.ok).toBe(false);
    if (drawing.ok) return;
    expect(drawing.source).toBe(true);
    expect(drawing.problems[0]).toEqual({ line: 2, message: "connection missing destination" });
  }, 30_000);

  test("draws a source once and keeps the picture", async () => {
    const source = "kept -> once";
    const first = draw(source);
    expect(draw(source)).toBe(first);
    expect((await first).ok).toBe(true);
  }, 30_000);
});

describe("diagramReport", () => {
  test("says nothing for a doc with no diagrams", async () => {
    expect(await diagramReport("No pictures here.")).toBeNull();
  });

  test("says when every diagram drew", async () => {
    expect(await diagramReport("```d2\na -> b\n```")).toBe("Its diagram drew.");
    expect(await diagramReport("```d2\na -> b\n```\n\n```d2\nb -> c\n```")).toBe("All 2 of its diagrams drew.");
  }, 30_000);

  test("names a diagram that did not draw, with its errors on the doc's own lines", async () => {
    const doc = ["Intro", "", "```d2", "a -> b", "```", "", "```d2", "a -> b", "c -> ", "```"].join("\n");
    expect(await diagramReport(doc)).toBe(
      [
        "1 of its 2 diagrams drew.",
        "The diagram that opens on line 7 did not draw, so the screen shows its source and the error instead: line 9: connection missing destination.",
      ].join("\n"),
    );
  }, 30_000);

  test("says when a diagram is too wide to see without scrolling", async () => {
    const wide = async (): Promise<Drawing> => ({ ok: true, src: "data:image/svg+xml;base64,", width: 1871, height: 580 });
    expect(WIDE).toBe(1507);
    expect(await diagramReport("Intro\n\n```d2\na -> b\n```", wide)).toBe(
      "Its diagram drew.\nThe diagram that opens on line 3 drew 1,871 pixels wide, so the owner scrolls sideways to see all of it. Turn it with direction: down, or split it.",
    );
  });

  test("tells a failure on Backboard's side from a fault in the source", async () => {
    const down = async (): Promise<Drawing> => ({ ok: false, source: false, problems: [{ message: "It took longer than 15 seconds to draw." }] });
    expect(await diagramReport("```d2\na -> b\n```", down)).toBe(
      "The diagram that opens on line 1 could not be drawn just now, on Backboard's side (It took longer than 15 seconds to draw.). The screen tries again when the row is opened.",
    );
  });
});

describe("Markdown", () => {
  test("shows a d2 block as a picture and leaves other code as code", async () => {
    const html = renderToStaticMarkup(await Markdown({ children: "Before.\n\n```d2\nweb -> api\n```\n\n```sh\necho d2\n```\n\nAfter." }));
    expect(html).toContain('<figure class="diagram"><img src="data:image/svg+xml;base64,');
    expect(html).toContain('alt="Diagram"');
    expect(html).toMatch(/style="width:clamp\(\d+px, var\(--diagram-room\) - 2px, \d+px\)"/);
    expect(html).toContain('<code class="language-sh">echo d2\n</code>');
    expect(html).not.toContain("web -&gt; api");
    expect(html.indexOf("Before.")).toBeLessThan(html.indexOf("<figure"));
    expect(html.indexOf("<figure")).toBeLessThan(html.indexOf("After."));
  }, 30_000);

  test("shows a block D2 refuses as its source, with the error", async () => {
    const html = renderToStaticMarkup(await Markdown({ children: "```d2\nx -> y\nz -> \n```" }));
    expect(html).toContain('<figure class="diagram undrawn">');
    expect(html).toContain("x -&gt; y\nz -&gt;");
    expect(html).toContain("This diagram did not draw, so here is its source.");
    expect(html).toContain("Line 2: connection missing destination");
  }, 30_000);

  test("raw HTML in a doc is still text", async () => {
    const html = renderToStaticMarkup(await Markdown({ children: '<img src="x" onerror="alert(1)">' }));
    expect(html).not.toContain("<img");
  });

  test("diagrams in a list are drawn where they stand", async () => {
    const html = renderToStaticMarkup(await Markdown({ children: "- step one\n\n  ```d2\n  a -> b\n  ```\n- step two" }));
    expect(html).toMatch(/<li>[\s\S]*<figure class="diagram">[\s\S]*<\/li>/);
  }, 30_000);
});
