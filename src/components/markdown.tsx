import type { Element, ElementContent, Root as HtmlRoot } from "hast";
import type { Root, RootContent, Text } from "mdast";
import { MarkdownAsync, type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { EXIT, SKIP, visit } from "unist-util-visit";

import type { Drawing } from "@/lib/d2";
import { DIAGRAM_INDEX, DIAGRAM_TAG, remarkDiagrams, SHOWN } from "@/lib/diagrams";
import { stretches, type Term } from "@/lib/search";
import { FOUND_ID } from "@/lib/view";

// A doc's own headings sit under the screen's headings, so they start one level down.
const COMPONENTS: Components = {
  h1: ({ children, id }) => <h3 id={id}>{children}</h3>,
  h2: ({ children, id }) => <h3 id={id}>{children}</h3>,
  h3: ({ children, id }) => <h4 id={id}>{children}</h4>,
  h4: ({ children, id }) => <h5 id={id}>{children}</h5>,
  h5: ({ children, id }) => <h6 id={id}>{children}</h6>,
  h6: ({ children, id }) => <h6 id={id}>{children}</h6>,
  a: ({ href, children }) => (
    <a href={href} rel="noreferrer noopener">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="tbl">
      <table>{children}</table>
    </div>
  ),
};

// As much of markdown's tree as naming a heading takes.
type Node = { type: string; position?: { start: { line: number } }; data?: { hProperties?: Record<string, unknown> }; children?: Node[] };

/** Gives the heading on each of the given lines its id, so a link to it has somewhere to land. */
function headingIds(anchors: ReadonlyMap<number, string>) {
  return () => (tree: Node) => {
    for (const node of tree.children ?? []) {
      const id = node.type === "heading" && node.position ? anchors.get(node.position.start.line) : undefined;
      if (id) node.data = { ...node.data, hProperties: { ...node.data?.hProperties, id } };
    }
  };
}

/**
 * Puts the id a search result links to at the start of the piece on the given line. It goes on an
 * empty element of its own, because a heading there already has an id.
 */
function foundHere(line: number) {
  return () => (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.position?.start.line !== line) return;
      // A node with no words of its own, which becomes the element named here.
      const place: Text = { type: "text", value: "", data: { hName: "span", hProperties: { id: FOUND_ID } } };
      if (node.type === "paragraph" || node.type === "heading" || node.type === "tableCell") node.children.unshift(place);
      // Before a code block and not inside it: a diagram's block is about to become a picture.
      else if (node.type === "code" && parent && index !== undefined) (parent.children as RootContent[]).splice(index, 0, place);
      else return;
      return EXIT;
    });
  };
}

/** Marks the words of a search wherever the doc shows them. */
function marked(terms: Term[]) {
  return () => (tree: HtmlRoot) => {
    visit(tree, "text", (node, index, parent) => {
      if (!parent || index === undefined) return;
      const parts = stretches(node.value, terms);
      if (!parts.some((part) => part.hit)) return;
      const made: ElementContent[] = parts.map((part) =>
        part.hit
          ? { type: "element", tagName: "mark", properties: {}, children: [{ type: "text", value: part.text }] }
          : { type: "text", value: part.text },
      );
      parent.children.splice(index, 1, ...made);
      return [SKIP, index + made.length];
    });
  };
}

/**
 * A d2 block of the doc, drawn. The picture is an image, so nothing in it runs or loads anything,
 * and it follows the device's light or dark like the page. It may be wider than the doc's lines, up
 * to the width of the pane; see SHOWN for how it is sized.
 */
export function Diagram({ drawing, source }: { drawing: Drawing | undefined; source: string }) {
  if (drawing?.ok) {
    const { width, height, src } = drawing;
    const full = Math.round(width * SHOWN.full);
    const narrowest = Math.round(width * SHOWN.narrowest);
    return (
      <figure className="diagram">
        {/* eslint-disable-next-line @next/next/no-img-element -- a data URL drawn on the server; there is nothing for next/image to optimize */}
        <img
          src={src}
          alt="Diagram"
          width={width}
          height={height}
          style={{ width: `clamp(${narrowest}px, var(--diagram-room) - 2px, ${full}px)` }}
        />
      </figure>
    );
  }
  const why = drawing?.source
    ? "This diagram did not draw, so here is its source."
    : "This diagram could not be drawn just now. It is tried again when the page is opened.";
  return (
    <figure className="diagram undrawn">
      <pre>
        <code>{source}</code>
      </pre>
      <figcaption>
        <span className="why">{why}</span>
        {drawing?.problems.map((problem, i) => (
          <span key={i} className="mu">
            {problem.line === undefined ? problem.message : `Line ${problem.line}: ${problem.message}`}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

type Props = {
  children: string;
  /** Ids for headings, by the line each heading is on in `children`, counted from 1. */
  anchors?: ReadonlyMap<number, string>;
  /** The words of a search, to mark in it. */
  terms?: Term[];
  /** The line of the piece that answers the search best, counted from 1. */
  found?: number;
};

/** Markdown as a thread wrote it, with its d2 blocks drawn. Raw HTML in a doc is shown as text, never run. */
export async function Markdown({ children, anchors, terms = [], found }: Props) {
  const drawings: Drawing[] = [];
  const plugins: Options["remarkPlugins"] = [remarkGfm, remarkDiagrams(drawings)];
  if (anchors?.size) plugins.push(headingIds(anchors));
  if (found !== undefined) plugins.unshift(foundHere(found));
  const components = {
    ...COMPONENTS,
    [DIAGRAM_TAG]: ({ node }: { node?: Element }) => (
      <Diagram drawing={drawings[Number(node?.properties?.[DIAGRAM_INDEX])]} source={String(node?.properties?.dataSource ?? "")} />
    ),
  } as Components;
  return <div className="md">{await MarkdownAsync({ children, remarkPlugins: plugins, rehypePlugins: terms.length ? [marked(terms)] : [], components })}</div>;
}
