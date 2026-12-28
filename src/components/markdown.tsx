import type { Element, Root as Page } from "hast";
import type { Root, RootContent, Text } from "mdast";
import type { CSSProperties } from "react";
import { MarkdownAsync, type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { EXIT, visit } from "unist-util-visit";

import { prAt, prName } from "@/lib/chain";
import type { Drawing } from "@/lib/d2";
import { DIAGRAM_INDEX, DIAGRAM_TAG, remarkDiagrams, SHOWN } from "@/lib/diagrams";
import { canShow, imageId, type Size } from "@/lib/images";
import { linkPulls, type Repos } from "@/lib/pull-names";
import { FOUND_ID } from "@/lib/view";

// A doc's own headings sit under the screen's headings, so they start one level down.
const COMPONENTS: Components = {
  h1: ({ children, id }) => <h3 id={id}>{children}</h3>,
  h2: ({ children, id }) => <h3 id={id}>{children}</h3>,
  h3: ({ children, id }) => <h4 id={id}>{children}</h4>,
  h4: ({ children, id }) => <h5 id={id}>{children}</h5>,
  h5: ({ children, id }) => <h6 id={id}>{children}</h6>,
  h6: ({ children, id }) => <h6 id={id}>{children}</h6>,
  // A link to a pull request, or to a page of one, gets its card (pull-tip.tsx).
  a: ({ href, children }) => {
    const pull = prAt(href ?? "");
    return (
      <a href={href} rel="noreferrer noopener" data-pull={pull ? prName(pull) : undefined}>
        {children}
      </a>
    );
  },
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
          style={{ width: `clamp(${narrowest}px, var(--room) - 2px, ${full}px)` }}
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

type Child = Element["children"][number];
const isImage = (node: Child): boolean => node.type === "element" && (node.tagName === "img" || (node.tagName === "a" && node.children.length > 0 && node.children.every(isImage)));
// The place a search result links to is an empty element (see foundHere).
const isBlank = (node: Child): boolean => (node.type === "text" ? node.value.trim() === "" : node.type === "element" && node.tagName === "span" && node.children.every(isBlank));

/**
 * Notes two things for the page: an image that has a link of the doc's own around it, as a link
 * cannot hold another, and a paragraph of nothing but images, which stand side by side. It reads the
 * page's elements and not markdown's, where a link and an image have more than one way to be written.
 *
 * In a link to a pull request an image's title becomes its description: the link gets a card, and
 * the title's own tooltip would show on top of that.
 */
function placeImages() {
  return (tree: Page) => {
    visit(tree, "element", (node: Element) => {
      if (node.tagName === "a") {
        const pull = prAt(String(node.properties.href ?? "")) !== null;
        visit(node, "element", (inside: Element) => {
          if (inside.tagName !== "img") return;
          inside.properties.dataLinked = true;
          if (!pull) return;
          inside.properties.ariaDescription = inside.properties.title;
          delete inside.properties.title;
        });
      }
      if (node.tagName === "p" && node.children.filter(isImage).length > 1 && node.children.every((child) => isImage(child) || isBlank(child))) {
        node.properties.className = ["images"];
      }
    });
  };
}

type DocImageProps = { src: string; alt: string; title?: string; description?: string; linked: boolean; images: ReadonlyMap<string, Size> };

/**
 * An image of the doc, and a link to the whole of it. How large it is shown is in globals.css, which
 * works it out from the image's own size, so the page leaves room for it before it has loaded.
 */
function DocImage({ src, alt, title, description, linked, images }: DocImageProps) {
  if (!canShow(src, images)) return <span className="noimage">{alt || "An image"} (this image is not in Backboard)</span>;
  const size = images.get(imageId(src) ?? "");
  const style = size && ({ "--w": size.width, "--h": size.height } as CSSProperties);
  // Served as it was sent, to who is signed in; next/image would fetch it without the sign-in. aria-description is newer than the rule.
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/role-supports-aria-props -- see above
  const image = <img src={src} alt={alt} title={title} aria-description={description} width={size?.width} height={size?.height} style={style} loading="lazy" />;
  if (linked) return image;
  return (
    <a className="image" href={src} style={style} target="_blank" rel="noreferrer noopener" aria-label={`Open the whole image${alt ? `: ${alt}` : ""}`}>
      {image}
    </a>
  );
}

const NO_IMAGES: ReadonlyMap<string, Size> = new Map();

type Props = {
  children: string;
  /** The size of each stored image the text shows, by its id. One that is not in here is not stored. */
  images?: ReadonlyMap<string, Size>;
  /** Ids for headings, by the line each heading is on in `children`, counted from 1. */
  anchors?: ReadonlyMap<number, string>;
  /** The repositories whose pull requests become links where the text names them. */
  repos?: Repos;
  /** The line of the piece that answers the search best, counted from 1. */
  found?: number;
};

/** Markdown as a thread wrote it, with its images, and its d2 blocks drawn. Raw HTML in a doc is shown as text, never run. */
export async function Markdown({ children, images = NO_IMAGES, anchors, repos, found }: Props) {
  const drawings: Drawing[] = [];
  const plugins: Options["remarkPlugins"] = [remarkGfm, remarkDiagrams(drawings)];
  if (anchors?.size) plugins.push(headingIds(anchors));
  if (repos?.size) plugins.push(linkPulls(repos));
  if (found !== undefined) plugins.unshift(foundHere(found));
  const components = {
    ...COMPONENTS,
    img: ({ src, alt, title, node }) => {
      const { dataLinked, ariaDescription } = node?.properties ?? {};
      const description = typeof ariaDescription === "string" ? ariaDescription : undefined;
      return <DocImage src={typeof src === "string" ? src : ""} alt={alt ?? ""} title={title} description={description} linked={dataLinked === true} images={images} />;
    },
    [DIAGRAM_TAG]: ({ node }: { node?: Element }) => (
      <Diagram drawing={drawings[Number(node?.properties?.[DIAGRAM_INDEX])]} source={String(node?.properties?.dataSource ?? "")} />
    ),
  } as Components;
  return <div className="md" data-words>{await MarkdownAsync({ children, remarkPlugins: plugins, rehypePlugins: [placeImages], components })}</div>;
}
