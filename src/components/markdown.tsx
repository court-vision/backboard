import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// A doc's own headings sit under the screen's headings, so they start one level down.
const COMPONENTS: Components = {
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
  h4: ({ children }) => <h5>{children}</h5>,
  h5: ({ children }) => <h6>{children}</h6>,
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

/** Markdown as a thread wrote it. Raw HTML in a doc is shown as text, never run. */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
