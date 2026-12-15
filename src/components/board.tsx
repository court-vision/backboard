import Link from "next/link";

import { readChain, type Chain } from "@/lib/chain";
import { ConfigError, getDb } from "@/lib/db";
import { splitDoc } from "@/lib/doc";
import { githubToken } from "@/lib/github";
import { docAt, docVersions, listRows, readRow, UserError, type Doc, type RowRead, type TreeRow } from "@/lib/store";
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
};

type Versions = Awaited<ReturnType<typeof docVersions>>;

/**
 * The one screen: every row on the left, the open row on the right. It shows what is stored. The
 * only thing it can change is a row's merge chain: start it, stop it, or read GitHub again.
 */
export async function Board({ user, selected, onlyMine, version, chainProblem }: Props) {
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
  if (onlyMine) rows = withSomethingOnOwner(rows);
  const query = onlyMine ? "?on=you" : "";
  const href = (id: string) => `/r/${encodeURIComponent(id)}${query}`;

  return (
    <Shell user={user} onlyMine={onlyMine} selected={open?.row.id}>
      <div className={`cols${open || missing ? " has-open" : ""}`}>
        <div className="list">
          {rows.length === 0 ? (
            <p className="mu">
              {total === 0
                ? "No rows yet. A thread creates the first one through the connector."
                : "Nothing is on you."}
            </p>
          ) : (
            <div role="list" aria-label="Rows">
              <div className="head" aria-hidden="true">
                <span>Row</span>
                <span>Status</span>
                <span>Plan</span>
                <span>On you</span>
              </div>
              {rows.map((row) => (
                <div role="listitem" key={row.id} className={`r${row.id === open?.row.id ? " sel" : ""}`}>
                  <div className="t" style={{ paddingLeft: row.depth * 18 }}>
                    <div>
                      <Link prefetch={false} href={href(row.id)} aria-current={row.id === open?.row.id ? "true" : undefined}>
                        {row.title}
                      </Link>
                      {onlyMine && row.onYou.length > 0 && (
                        <ul className="mine">
                          {row.onYou.map((line, index) => (
                            <li key={index}>{line}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                  <div className="c">
                    {row.status}
                    {row.waitingOn && <span className="mu"> {row.waitingOn}</span>}
                  </div>
                  <div className="c">
                    {row.planTotal > 0 && (
                      <>
                        <progress max={row.planTotal} value={row.planDone} aria-label="Plan progress" />{" "}
                        {row.planDone} of {row.planTotal}
                      </>
                    )}
                  </div>
                  <div className="c oy">{row.onYou.length > 0 && <b>{row.onYou.length}</b>}</div>
                </div>
              ))}
            </div>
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
          <Detail open={open} chain={chain} chainProblem={chainProblem} shown={shown} versions={versions} href={href} backHref={`/${query}`} />
        )}
      </div>
    </Shell>
  );
}

/** Rows with something on the owner, plus the rows above each, so the nesting still reads. */
function withSomethingOnOwner(rows: TreeRow[]): TreeRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const keep = new Set<string>();
  for (const row of rows) {
    if (row.onYou.length === 0) continue;
    for (let at: TreeRow | undefined = row; at && !keep.has(at.id); at = at.parentId ? byId.get(at.parentId) : undefined) {
      keep.add(at.id);
    }
  }
  return rows.filter((row) => keep.has(row.id));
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

function Detail({
  open,
  chain,
  chainProblem,
  shown,
  versions,
  href,
  backHref,
}: {
  open: RowRead;
  chain: Chain | null;
  chainProblem?: string;
  shown: Doc | null;
  versions: Versions;
  href: (id: string) => string;
  backHref: string;
}) {
  const { row, doc, above } = open;
  const parts = shown ? splitDoc(shown.body) : null;
  const old = shown !== null && doc !== null && shown.version !== doc.version;

  return (
    <article className="detail" aria-label={row.title}>
      <p className="back">
        <Link prefetch={false} href={backHref}>All rows</Link>
      </p>
      <h2>{row.title}</h2>
      <dl className="facts">
        <dt>Status</dt>
        <dd>
          {row.status}
          {row.archived && <span className="mu"> (archived)</span>}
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
              <li key={index}>{line}</li>
            ))}
          </ul>
        ) : (
          <p className="mu">Nothing.</p>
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
