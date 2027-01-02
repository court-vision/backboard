import Link from "next/link";

import { shownText, type DesignDoc, type DesignDocRead, type DesignDocVersion } from "@/lib/design-docs";
import type { Size } from "@/lib/images";
import type { Repos } from "@/lib/pull-names";
import type { Place } from "@/lib/search";
import type { TreeRow } from "@/lib/store";
import { docPath, FOUND_ID, rowPath, viewQuery } from "@/lib/view";

import { DocText, OldNote, VersionsLine } from "./doc-text";
import { Ago, LocalTime } from "./local-time";
import { RowMarks } from "./results";
import { ViewLink } from "./searching";
import { ListToggle } from "./split";

/** How many docs an open row lists before the rest is under a click. */
const SHOWN = 5;

/** The docs of the open row, under its plan: the one that changed last first. */
export function RowDocs({ docs, now }: { docs: DesignDoc[]; now: number }) {
  const list = (some: DesignDoc[]) => (
    <ul className="box">
      {some.map((doc) => (
        <li key={doc.id} className="ddoc">
          <ViewLink path={docPath(doc.id)}>{doc.title}</ViewLink>
          <span className="mu sm ddoc-w">
            <Ago iso={doc.updatedAt} now={now} what="Updated" />
          </span>
          <span className="mu sm ddoc-a">{doc.about}</span>
        </li>
      ))}
    </ul>
  );
  const more = docs.slice(SHOWN);
  return (
    <section className="blk" aria-labelledby="docs-h">
      <div className="blk-h">
        <h3 className="h" id="docs-h">
          Docs
        </h3>
        <span className="mu sm">{docs.length}</span>
      </div>
      {list(docs.slice(0, SHOWN))}
      {more.length > 0 && (
        <details className="ticked">
          <summary className="mu sm">{more.length} more</summary>
          {list(more)}
        </details>
      )}
    </section>
  );
}

const HERE = viewQuery({ list: "docs", q: "" });

/** Every doc, as the list on the left: by row, and the rows in the order he picked for the list. */
export function DocsList({ rows, docs, selected, now }: { rows: TreeRow[]; docs: ReadonlyMap<string, DesignDoc[]>; /** The id of the open doc, if any. */ selected?: string; now: number }) {
  const having = rows.filter((row) => docs.has(row.id));
  if (having.length === 0) return <p className="mu empty">No docs yet. A thread adds the first one through the connector.</p>;
  return having.map((row) => (
    <section key={row.id} className="section" aria-label={row.title}>
      <h2 className="sech plain">
        <Link prefetch={false} href={`${rowPath(row.id)}${HERE}`}>
          {row.title}
        </Link>
        <span className="n">{docs.get(row.id)!.length}</span>
      </h2>
      <div role="list" aria-label={`Docs of ${row.title}`}>
        {docs.get(row.id)!.map((doc) => (
          <div role="listitem" key={doc.id}>
            <Link prefetch={false} href={`${docPath(doc.id)}${HERE}`} className={`row of-doc${doc.id === selected ? " sel" : ""}`} aria-current={doc.id === selected ? "true" : undefined}>
              <span className="row-t">{doc.title}</span>
              <span className="row-w mu sm">
                <Ago iso={doc.updatedAt} now={now} what="Updated" />
              </span>
              <span className="about mu">{doc.about}</span>
            </Link>
          </div>
        ))}
      </div>
    </section>
  ));
}

type Props = DesignDocRead & {
  /** The title of the row it belongs to. */
  rowTitle: string;
  versions: DesignDocVersion[];
  images: ReadonlyMap<string, Size>;
  repos: Repos;
  /** The place in it that answers the search best. */
  found?: Place;
  listHidden: boolean;
  now: number;
};

/** An open doc, in the place of the row it belongs to. It is read here and written by threads. */
export function DesignDocDetail({ doc, shown, rowTitle, versions, images, repos, found, listHidden, now }: Props) {
  const old = shown.version !== doc.version;
  const text = shownText(shown.body, shown.title);
  return (
    <article className="sheet" aria-label={shown.title}>
      <RowMarks drawn={now} />
      <header className="hd">
        <ViewLink className="btn only-m" path="/">
          ‹ List
        </ViewLink>
        <ListToggle hidden={listHidden} />
        <ViewLink className="btn up" path={rowPath(doc.rowId)} title={`Back to the row: ${rowTitle}`}>
          ‹ <span>{rowTitle}</span>
        </ViewLink>
        <h2 className="ttl">{shown.title}</h2>
        {doc.archived && <span className="chip t-idle">Archived</span>}
      </header>
      <div className="scroll">
        {old && <OldNote what="doc" path={docPath(doc.id)} shown={shown} newest={doc.version} />}
        <p className="meta sm">
          <span className="mu">
            Updated <LocalTime iso={doc.updatedAt} />
            {doc.updatedBy && <> by {doc.updatedBy}</>}
          </span>
        </p>
        <p className="waiting" id={found?.part === "about" ? FOUND_ID : undefined}>
          <span className="h">About</span> <span data-words>{shown.about}</span>
        </p>
        {text && (
          <DocText images={images} repos={repos} found={found?.part === "doc" ? found.at : undefined}>
            {text}
          </DocText>
        )}
        <VersionsLine path={docPath(doc.id)} shown={shown} versions={versions} old={old} />
      </div>
    </article>
  );
}
