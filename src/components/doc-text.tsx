import { docHeadings } from "@/lib/doc";
import type { Size } from "@/lib/images";
import type { Repos } from "@/lib/pull-names";

import { LocalTime } from "./local-time";
import { Markdown } from "./markdown";
import { ViewLink } from "./searching";

type Props = {
  /** Markdown, as a thread wrote it. */
  children: string;
  /** The stored images it shows, by id. */
  images: ReadonlyMap<string, Size>;
  /** The repositories whose pull requests it can name. */
  repos: Repos;
  /** The line that answers the search best, counted from 1. */
  found?: number;
};

/** The text of a doc, a row's or a design doc's, under a line of links to its sections. */
export function DocText({ children: text, images, repos, found }: Props) {
  const headings = docHeadings(text);
  const top = Math.min(...headings.map((heading) => heading.level));
  const contents = headings.filter((heading) => heading.level === top);
  const anchors = new Map(headings.map((heading) => [heading.line, heading.id]));
  return (
    <section className="doc" aria-label="Doc">
      {/* A doc with one section has nowhere to jump to. */}
      {contents.length > 1 && (
        <nav className="toc sm" aria-label="In this doc">
          <span className="mu">In this doc</span>
          {contents.map((heading) => (
            <a key={heading.id} href={`#${heading.id}`}>
              {heading.text}
            </a>
          ))}
        </nav>
      )}
      <Markdown images={images} anchors={anchors} repos={repos} found={found}>
        {text}
      </Markdown>
    </section>
  );
}

type Version = { version: number; writtenAt: string; writtenBy: string | null };

/** The foot of an open row or doc: which version this is, and the way to the others. */
export function VersionsLine({ path, shown, versions, old }: { path: string; shown: Version; versions: Version[]; old: boolean }) {
  return (
    <div className="mu sm versions">
      <p>
        Version {shown.version}, saved <LocalTime iso={shown.writtenAt} />
        {shown.writtenBy && <> by {shown.writtenBy}</>}.
      </p>
      {versions.length > 1 && (
        <details open={old}>
          <summary>All {versions.length} versions</summary>
          <p>
            {versions.map((entry) =>
              entry.version === shown.version ? (
                <b key={entry.version}>{entry.version}</b>
              ) : (
                <ViewLink key={entry.version} path={path} version={entry.version}>
                  {entry.version}
                </ViewLink>
              ),
            )}
          </p>
        </details>
      )}
    </div>
  );
}

/** Says over an earlier version that it is one. `what` is the thing it is a version of: "row" or "doc". */
export function OldNote({ what, path, shown, newest }: { what: string; path: string; shown: Version; newest: number }) {
  return (
    <p className="note" role="status">
      This is the {what} as it was at version {shown.version}, saved <LocalTime iso={shown.writtenAt} />
      {shown.writtenBy && <> by {shown.writtenBy}</>}. <ViewLink path={path}>Read the newest, version {newest}</ViewLink>.
    </p>
  );
}
