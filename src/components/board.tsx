import Link from "next/link";

import { readChain, type Chain } from "@/lib/chain";
import { ConfigError, getDb } from "@/lib/db";
import { splitDoc } from "@/lib/doc";
import { githubToken } from "@/lib/github";
import { isDone, SECTION_TITLE, sectionRows, type Section } from "@/lib/sections";
import { CHAIN_ON_YOU_PREFIX, docAt, docVersions, listRows, markStands, markWrittenOver, readRow, UserError, type Doc, type OwnerMove, type RowRead, type TreeRow } from "@/lib/store";
import { webhookSecret } from "@/lib/webhook";

import { ChainSection } from "./chain";
import { LocalTime } from "./local-time";
import { Markdown } from "./markdown";

type Props = {
  user: string;
  /** The id of the row whose doc is open, if any. */
  selected?: string;
  /** Show only rows with something on the owner, and the rows above them. */
  onlyMine: boolean;
  /** An earlier version of the open row's doc to show instead of the newest. */
  version?: number;
  /** What went wrong with the last press of a merge chain button, if anything. */
  chainProblem?: string;
  /** The last press of Mark done was not made, because the row had changed since the page was drawn. */
  rowChanged?: boolean;
};

type Versions = Awaited<ReturnType<typeof docVersions>>;

/**
 * The one screen: every row on the left, the open row on the right. It shows what is stored. What
 * it can change is small and the owner's own: a row's merge chain (start it, stop it, read GitHub
 * again), and his side of a row (mark it Done, tick off a line that is on him, and undo either).
 *
 * The list has three sections. Live is open. Later and Done are closed until the owner opens them,
 * except the one that holds the open row, and except in the view of what is on the owner, where
 * every row shown is there to be seen.
 */
export async function Board({ user, selected, onlyMine, version, chainProblem, rowChanged }: Props) {
  let rows: TreeRow[];
  let open: RowRead | null = null;
  let chain: Chain | null = null;
  let shown: Doc | null = null;
  let versions: Versions = [];
  let missing = false;

  try {
    const db = await getDb();
    rows = await listRows(db);
    if (selected !== undefined) {
      try {
        open = await readRow(db, selected);
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        missing = true;
      }
    }
    if (open) {
      chain = await readChain(db, open.row.id);
      versions = await docVersions(db, open.row.id);
      shown = open.doc;
      if (version !== undefined && open.doc && version !== open.doc.version) {
        shown = (await docAt(db, open.row.id, version)) ?? open.doc;
      }
    }
  } catch (error) {
    if (error instanceof ConfigError) return <Shell user={user} onlyMine={onlyMine}><p role="alert">Backboard is not set up yet: {error.message}</p></Shell>;
    throw error;
  }

  const total = rows.length;
  // Where a row sits is settled on the whole list, so the narrowed view shows it in the same section.
  let sections = sectionRows(rows);
  if (onlyMine) {
    const keep = withSomethingOnOwner(rows);
    sections = sections.map((section) => ({ ...section, rows: section.rows.filter((row) => keep.has(row.id)) })).filter((section) => section.rows.length > 0);
  }
  const query = onlyMine ? "?on=you" : "";
  const href = (id: string) => `/r/${encodeURIComponent(id)}${query}`;

  return (
    <Shell user={user} onlyMine={onlyMine} selected={open?.row.id}>
      <div className={`cols${open || missing ? " has-open" : ""}`}>
        <div className="list">
          {sections.length === 0 ? (
            <p className="mu">
              {total === 0
                ? "No rows yet. A thread creates the first one through the connector."
                : "Nothing is on you."}
            </p>
          ) : (
            <>
              <div className="head" aria-hidden="true">
                <span>Row</span>
                <span>Status</span>
                <span>Plan</span>
                <span>On you</span>
              </div>
              {sections.map((section) => (
                <SectionList
                  key={section.name}
                  section={section}
                  startsOpen={onlyMine || section.name === "live" || section.rows.some((row) => row.id === open?.row.id)}
                  selected={open?.row.id}
                  onlyMine={onlyMine}
                  href={href}
                />
              ))}
            </>
          )}
        </div>

        {missing && (
          <div className="detail">
            <p className="back">
              <Link prefetch={false} href={`/${query}`}>All rows</Link>
            </p>
            <p role="alert">There is no row with the id “{selected}”.</p>
          </div>
        )}
        {open && (
          <Detail open={open} chain={chain} chainProblem={chainProblem} shown={shown} versions={versions} href={href} backHref={`/${query}`} onlyMine={onlyMine} rowChanged={rowChanged === true} />
        )}
      </div>
    </Shell>
  );
}

/**
 * One section of the list, under a line that opens and closes it. The line counts the section's
 * rows, and on a section that starts closed it also says how much inside is on the owner, so an ask
 * is never out of sight without a sign of it.
 */
function SectionList({
  section,
  startsOpen,
  selected,
  onlyMine,
  href,
}: {
  section: Section;
  startsOpen: boolean;
  selected?: string;
  onlyMine: boolean;
  href: (id: string) => string;
}) {
  const title = SECTION_TITLE[section.name];
  return (
    <details className="section" open={startsOpen}>
      <summary>
        {title} <span className="n">({section.rows.length})</span>
        {section.name !== "live" && section.onYou > 0 && (
          <span className="n">
            {" · "}
            <b>{section.onYou}</b> on you
          </span>
        )}
      </summary>
      <div role="list" aria-label={`${title} rows`}>
        {section.rows.map((row) => (
          <div role="listitem" key={row.id}>
            {/* The whole row is the way in: one link around every column, with nothing inside it that looks like a link. */}
            <Link prefetch={false} href={href(row.id)} className={`r${row.id === selected ? " sel" : ""}`} aria-current={row.id === selected ? "true" : undefined}>
              <div className="t" style={{ paddingLeft: row.depth * 18 }}>
                <span className="ti">{row.title}</span>
                {onlyMine && row.onYou.length > 0 && (
                  <ul className="mine">
                    {row.onYou.map((line, index) => (
                      <li key={index}>{line}</li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="c">
                {row.status}
                {row.waitingOn && <span className="mu"> {row.waitingOn}</span>}
              </div>
              <div className="c">
                {row.planTotal > 0 && (
                  <>
                    <progress max={row.planTotal} value={row.planDone} aria-label="Plan progress" /> {row.planDone} of {row.planTotal}
                  </>
                )}
              </div>
              <div className="c oy">{row.onYou.length > 0 && <b>{row.onYou.length}</b>}</div>
            </Link>
          </div>
        ))}
      </div>
    </details>
  );
}

/** The ids of the rows with something on the owner, and of the rows above each, so the nesting still reads. */
function withSomethingOnOwner(rows: TreeRow[]): Set<string> {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const keep = new Set<string>();
  for (const row of rows) {
    if (row.onYou.length === 0) continue;
    for (let at: TreeRow | undefined = row; at && !keep.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
      keep.add(at.id);
    }
  }
  return keep;
}

function Shell({
  user,
  onlyMine,
  selected,
  children,
}: {
  user: string;
  onlyMine: boolean;
  selected?: string;
  children: React.ReactNode;
}) {
  const path = selected ? `/r/${encodeURIComponent(selected)}` : "/";
  return (
    <div className="page">
      <header className="top">
        <h1>
          <Link prefetch={false} href="/">Backboard</Link>
        </h1>
        <nav className="sm" aria-label="Which rows">
          {onlyMine ? <Link prefetch={false} href={path}>All rows</Link> : <b>All rows</b>}
          {" · "}
          {onlyMine ? <b>Only rows with something on you</b> : <Link prefetch={false} href={`${path}?on=you`}>Only rows with something on you</Link>}
        </nav>
        <form className="who sm" method="post" action="/api/auth/sign-out">
          <span className="mu">{user}</span> <button type="submit">Sign out</button>
        </form>
      </header>
      {children}
    </div>
  );
}

/**
 * One of the owner's moves on the open row, as a button. It posts to /api/row, which makes the
 * move and draws the row again. `line` is the on_you line a tick or a put-back is about.
 */
function Move({ row, move, line, seen, onlyMine, label, about }: { row: string; move: OwnerMove["move"]; line?: string; seen?: string; onlyMine: boolean; label: string; about?: string }) {
  return (
    <form className="move" method="post" action="/api/row">
      <input type="hidden" name="row" value={row} />
      {line !== undefined && <input type="hidden" name="line" value={line} />}
      {seen !== undefined && <input type="hidden" name="seen" value={seen} />}
      {onlyMine && <input type="hidden" name="on" value="you" />}
      <button type="submit" name="do" value={move} aria-label={about}>
        {label}
      </button>
    </form>
  );
}

function Detail({
  open,
  chain,
  chainProblem,
  shown,
  versions,
  href,
  backHref,
  onlyMine,
  rowChanged,
}: {
  open: RowRead;
  chain: Chain | null;
  chainProblem?: string;
  shown: Doc | null;
  versions: Versions;
  href: (id: string) => string;
  backHref: string;
  onlyMine: boolean;
  rowChanged: boolean;
}) {
  const { row, doc, above } = open;
  const parts = shown ? splitDoc(shown.body) : null;
  const old = shown !== null && doc !== null && shown.version !== doc.version;
  const mark = row.ownerMark;
  const marked = markStands(row);
  // Newest first: the line he just ticked is the one he may want back.
  const ticked = [...row.ticked].reverse();

  return (
    <article className="detail" aria-label={row.title}>
      <p className="back">
        <Link prefetch={false} href={backHref}>All rows</Link>
      </p>
      <h2>{row.title}</h2>
      {rowChanged && (
        <p className="note" role="alert">
          Nothing was marked: this row changed after the page you pressed on was drawn. This is the row as it is now. Mark it done if that still fits.
        </p>
      )}
      <dl className="facts">
        <dt>Status</dt>
        <dd>
          {row.status}
          {row.archived && <span className="mu"> (archived)</span>}
          {marked && mark && (
            <span className="mu">
              {" "}
              · marked by {mark.by}, <LocalTime iso={mark.at} />
            </span>
          )}
          {!row.archived && marked && <Move row={row.id} move="not-done" onlyMine={onlyMine} label="Undo" about="Undo marking this row done" />}
          {/* The mark is made on the row as this page shows it: `seen` is when it last changed. */}
          {!row.archived && !marked && !isDone(row.status) && <Move row={row.id} move="done" seen={row.updatedAt} onlyMine={onlyMine} label="Mark done" />}
          {mark?.overridden && markWrittenOver(row) && (
            <span className="mu sm over">
              {mark.by} marked this row {mark.status}, <LocalTime iso={mark.at} />. {mark.overridden.by ?? "A thread"} set it to {mark.overridden.status}, <LocalTime iso={mark.overridden.at} />.
            </span>
          )}
        </dd>
        {row.waitingOn && (
          <>
            <dt>Waiting</dt>
            <dd>{row.waitingOn}</dd>
          </>
        )}
        <dt>Thread</dt>
        <dd>{row.threadUrl ? <a href={row.threadUrl} rel="noreferrer noopener">Open the thread</a> : <span className="mu">None linked</span>}</dd>
        <dt>Updated</dt>
        <dd>
          <LocalTime iso={row.updatedAt} />
          {row.updatedBy && <> by {row.updatedBy}</>}
        </dd>
        <dt>Reads</dt>
        <dd>
          Its own doc
          {above.length > 0 && (
            <>
              {" "}and the {above.length === 1 ? "doc" : "docs"} of{" "}
              {above.map((entry, index) => (
                <span key={entry.row.id}>
                  {index > 0 && ", "}
                  <Link prefetch={false} href={href(entry.row.id)}>{entry.row.title}</Link>
                </span>
              ))}
            </>
          )}
        </dd>
      </dl>

      <section className="sec">
        <h3>On you</h3>
        {row.onYou.length > 0 ? (
          <ul>
            {row.onYou.map((line, index) => (
              <li key={index}>
                {line}
                {/* The merge chain's own lines follow the chain, so they are not his to tick. */}
                {!row.archived && !line.startsWith(CHAIN_ON_YOU_PREFIX) && (
                  <Move row={row.id} move="tick" line={line} onlyMine={onlyMine} label="Tick off" about={`Tick off: ${line}`} />
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mu">Nothing.</p>
        )}
        {ticked.length > 0 && (
          <details className="ticked">
            <summary className="mu sm">Ticked off on the screen ({ticked.length})</summary>
            <ul>
              {ticked.map((entry) => (
                <li key={entry.line}>
                  <s>{entry.line}</s>{" "}
                  <span className="mu sm">
                    {entry.by}, <LocalTime iso={entry.at} />
                  </span>
                  {!row.archived && <Move row={row.id} move="untick" line={entry.line} onlyMine={onlyMine} label="Put back" about={`Put back: ${entry.line}`} />}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {chain && (
        <ChainSection chain={chain} canRun={githubToken() !== null} hasWebhook={webhookSecret() !== null} problem={chainProblem} />
      )}

      {old && shown && doc && (
        <p className="note" role="status">
          You are reading version {shown.version} of this doc. <Link prefetch={false} href={href(row.id)}>Read the newest, version {doc.version}</Link>.
        </p>
      )}

      {parts?.chain != null && (
        <section className="sec">
          <h3>PR chain</h3>
          {parts.chain ? <Markdown>{parts.chain}</Markdown> : <p className="mu">Empty.</p>}
        </section>
      )}

      {parts?.plan != null && (
        <section className="sec">
          <h3>Plan</h3>
          {parts.planTotal > 0 && (
            <p className="bar">
              <progress max={parts.planTotal} value={parts.planDone} aria-label="Plan progress" />
              <span>
                {parts.planDone} of {parts.planTotal} done
              </span>
            </p>
          )}
          {parts.plan ? <Markdown>{parts.plan}</Markdown> : <p className="mu">Empty.</p>}
        </section>
      )}

      <section className="doc">
        {!shown && <p className="mu">No doc yet.</p>}
        {parts?.rest && <Markdown>{parts.rest}</Markdown>}
      </section>

      {shown && (
        <p className="mu sm versions">
          Doc version {shown.version}, written <LocalTime iso={shown.writtenAt} />
          {shown.writtenBy && <> by {shown.writtenBy}</>}.
          {versions.length > 1 && (
            <>
              {" "}All versions:{" "}
              {versions.map((entry, index) => (
                <span key={entry.version}>
                  {index > 0 && " "}
                  {entry.version === shown.version ? (
                    <b>{entry.version}</b>
                  ) : (
                    <Link prefetch={false} href={`${href(row.id)}${href(row.id).includes("?") ? "&" : "?"}v=${entry.version}`}>{entry.version}</Link>
                  )}
                </span>
              ))}
            </>
          )}
        </p>
      )}
    </article>
  );
}
