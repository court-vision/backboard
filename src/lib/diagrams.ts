import type { Code, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";

import { draw as drawD2, type Drawing } from "./d2";

/**
 * Diagrams in a doc: a fenced code block marked d2 is drawn as a picture. Everything else in a doc
 * stays markdown as a thread wrote it.
 */

/** A diagram's source in a doc, and the line its opening fence is on (counted from 1). */
export type Block = { source: string; line: number };

export function isDiagram(lang: string | null | undefined): boolean {
  return lang?.trim().toLowerCase() === "d2";
}

/** A doc as markdown reads it, with the parts of GitHub's markdown the screen shows. */
export const docTree = (markdown: string): Root => unified().use(remarkParse).use(remarkGfm).parse(markdown);

/** The diagrams in a doc, in order, as markdown reads it (a fence in a list or a quote counts too). */
export function diagramBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  visit(docTree(markdown), "code", (node: Code) => {
    if (isDiagram(node.lang) && node.position) blocks.push({ source: node.value, line: node.position.start.line });
  });
  return blocks;
}

/** The element a diagram becomes in the doc's tree, and the attribute that says which drawing it is. */
export const DIAGRAM_TAG = "backboard-diagram";
export const DIAGRAM_INDEX = "dataDiagram";

/**
 * A remark plugin that draws each d2 block of a doc and puts a placeholder where it was. The
 * drawings land in `into`, in the placeholders' order, for the page to show (see markdown.tsx).
 */
export function remarkDiagrams(into: Drawing[], draw: (source: string) => Promise<Drawing> = drawD2) {
  return () => async (tree: Root) => {
    const found: { node: Code; index: number; parent: { children: RootContent[] } }[] = [];
    visit(tree, "code", (node: Code, index, parent) => {
      if (isDiagram(node.lang) && parent && index !== undefined) found.push({ node, index, parent: parent as { children: RootContent[] } });
    });
    if (found.length === 0) return;
    const drawn = await Promise.all(found.map(({ node }) => draw(node.value)));
    found.forEach(({ node, index, parent }, i) => {
      into.push(drawn[i]);
      // A node of a kind markdown does not know, which becomes the element named here.
      parent.children[index] = {
        type: "diagram",
        data: { hName: DIAGRAM_TAG, hProperties: { [DIAGRAM_INDEX]: into.length - 1, dataSource: node.value } },
      } as unknown as RootContent;
    });
  };
}

/**
 * How big the screen shows a diagram, as shares of the size D2 draws it. D2's type is large beside
 * a doc's (16 pixels for a shape, 28 for a container's name), so a diagram is shown at most at
 * FULL. One wider than the room the pane gives it shrinks to fit, but not below NARROWEST, where
 * its smallest words are still readable; past that it scrolls sideways. ROOM is the most the pane
 * ever gives (the .scroll > * width in globals.css).
 */
export const SHOWN = { full: 0.8, narrowest: 0.65, room: 980 } as const;

/** Wider than this as D2 draws it, a diagram scrolls sideways in the widest pane. */
export const WIDE = Math.floor(SHOWN.room / SHOWN.narrowest);

/** What a thread is told about the diagrams in a doc it just saved, or null when the doc has none. */
export async function diagramReport(markdown: string, draw: (source: string) => Promise<Drawing> = drawD2): Promise<string | null> {
  const blocks = diagramBlocks(markdown);
  if (blocks.length === 0) return null;
  const drawn = await Promise.all(blocks.map((block) => draw(block.source)));
  const notes: string[] = [];
  let wide = 0;
  blocks.forEach((block, i) => {
    const drawing = drawn[i];
    const where = `The diagram that opens on line ${block.line}`;
    if (drawing.ok) {
      if (drawing.width > WIDE) {
        wide += 1;
        notes.push(`${where} drew ${drawing.width.toLocaleString("en-US")} pixels wide, so the owner scrolls sideways to see all of it. Turn it with direction: down, or split it.`);
      }
      return;
    }
    if (!drawing.source) {
      notes.push(`${where} could not be drawn just now, on Backboard's side (${drawing.problems[0]?.message ?? "no reason given"}). The screen tries again when the row is opened.`);
      return;
    }
    const problems = drawing.problems.map((problem) =>
      problem.line === undefined ? problem.message : `line ${block.line + problem.line}: ${problem.message}`,
    );
    notes.push(`${where} did not draw, so the screen shows its source and the error instead: ${problems.join("; ")}.`);
  });
  const total = blocks.length;
  const failed = notes.length - wide;
  const head = failed === 0 ? (total === 1 ? "Its diagram drew." : `All ${total} of its diagrams drew.`) : total === 1 ? null : `${total - failed} of its ${total} diagrams drew.`;
  return [head, ...notes].filter((line) => line !== null).join("\n");
}
