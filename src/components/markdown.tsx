import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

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

type Props = {
  children: string;
  /** Ids for headings, by the line each heading is on in `children`, counted from 1. */
  anchors?: ReadonlyMap<number, string>;
};

/** Markdown as a thread wrote it. Raw HTML in a doc is shown as text, never run. */
export function Markdown({ children, anchors }: Props) {
  const plugins: Options["remarkPlugins"] = anchors?.size ? [remarkGfm, headingIds(anchors)] : [remarkGfm];
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={plugins} components={COMPONENTS}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
