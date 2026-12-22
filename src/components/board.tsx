import { cookies } from "next/headers";
import Link from "next/link";

import { Logo } from "@/components/logo";
import { prName, readChain, readChains, type Chain } from "@/lib/chain";
import { chainStatus } from "@/lib/chain-status";
import { ConfigError, getDb } from "@/lib/db";
import { docHeadings, splitDoc } from "@/lib/doc";
import { githubToken } from "@/lib/github";
import { LIST_HIDDEN_COOKIE, LIST_WIDTH_COOKIE, parseListHidden, parseListWidth, parseSections, parseSort, sectionOpen, SECTIONS_COOKIE, SORT_COOKIE } from "@/lib/prefs";
import { isDone, SECTION_TITLE, sectionRows, type Section } from "@/lib/sections";
import { parseQuery, search, type Place, type Query, type Result, type Term } from "@/lib/search";
import { liveMark } from "@/lib/live";
import { ties } from "@/lib/nesting";
import { sortRows, timeShown, type SortName } from "@/lib/sort";
import { CHAIN_ON_YOU_PREFIX, docAt, docVersions, listRows, markStands, markWrittenOver, readRow, UserError, type Doc, type OwnerMove, type RowRead, type TreeRow } from "@/lib/store";
import { FOUND_ID, viewQuery, type View } from "@/lib/view";
import { webhookSecret } from "@/lib/webhook";

import { ChainSection } from "./chain";
import { MiniGraph } from "./chain-graph";
import { Live } from "./live";
import { Ago, LocalTime } from "./local-time";
import { Markdown } from "./markdown";
import { Marked, Results } from "./results";
import { SearchBox } from "./search-box";
import { SortPicker } from "./sort-picker";
import { ListToggle, Split } from "./split";
import { tone } from "./tone";
import { ViewFields } from "./view-fields";

type Props = {
  user: string;
  /** The id of the row whose doc is open, if any. */
  selected?: string;
  /** What the list is narrowed to, and what he is searching for. */
  view: View;
  /** An earlier version of the open row's doc to show instead of the newest. */
  version?: number;
  /** What went wrong with the last press of a merge chain button, if anything. */
  chainProblem?: string;
  /** The last press of Mark done was not made, because the row had changed since the page was drawn. */
  rowChanged?: boolean;
};

type Versions = Awaited<ReturnType<typeof docVersions>>;

/**
 * The one screen: every row in a list on the left, the open row on the right, and a divider
 * between them that drags. Each side scrolls on its own. It shows what is stored. What it can
 * change is small and the owner's own: a row's merge chain (start it, stop it, read GitHub again),
 * and his side of a row (mark it Done, tick off a line that is on him, and undo either).
 *
 * The rows are in the order he picked above the list (lib/sort), and a row whose merge chain is not
 * finished says where the chain stands. When a chain moves, the screen draws itself again (./live).
 *
 * The list has three sections. Live starts open, Later and Done start closed, and each stays the
 * way he last left it. Two things overrule that: the section that holds the open row is open, and
 * in the view of what is on the owner every row shown is there to be seen.
 *
 * A search takes the list's place with what it found, over every row whatever the list was narrowed
 * to, and its words are marked in the open row.
 */
export async function Board({ user, selected, view, version, chainProblem, rowChanged }: Props) {
  const { onlyMine } = view;
  const query = parseQuery(view.q);
  let rows: TreeRow[];
  let open: RowRead | null = null;
  let chain: Chain | null = null;
  let chains: Map<string, Chain>;
  let shown: Doc | null = null;
  let versions: Versions = [];
  let results: Result[] = [];
  let missing = false;
  const mark = liveMark(); // taken before the rows are read: see lib/live

  try {
    const db = await getDb();
    rows = await listRows(db);
    chains = await readChains(db);
    if (query) results = await search(db, query);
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
    if (error instanceof ConfigError) {
      return (
        <Shell user={user} onlyMine={onlyMine}>
          <p className="setup" role="alert">Backboard is not set up yet: {error.message}</p>
        </Shell>
      );
    }
    throw error;
  }

  // How he left the screen laid out. See lib/prefs.
  const jar = await cookies();
  const listWidth = parseListWidth(jar.get(LIST_WIDTH_COOKIE)?.value);
  const listHidden = parseListHidden(jar.get(LIST_HIDDEN_COOKIE)?.value);
  const choices = parseSections(jar.get(SECTIONS_COOKIE)?.value);
  const sort = parseSort(jar.get(SORT_COOKIE)?.value);
  const now = clock();

  const total = rows.length;
  const onYou = rows.reduce((sum, row) => sum + row.onYou.length, 0);
  // Where a row sits is settled on the whole list, so the narrowed view shows it in the same section.
  let sections = sectionRows(sortRows(rows, sort));
  if (onlyMine) {
    const keep = withSomethingOnOwner(rows);
    sections = sections.map((section) => ({ ...section, rows: section.rows.filter((row) => keep.has(row.id)) })).filter((section) => section.rows.length > 0);
  }
  const href = (id: string) => `/r/${encodeURIComponent(id)}${viewQuery(view)}`;
  const backHref = `/${viewQuery(view)}`;
  // The place in the open row that answers the search best. It is a place in the newest doc.
  const found = shown === (open?.doc ?? null) ? results.find((result) => result.row.id === open?.row.id)?.passages[0]?.place : undefined;

  const list =
    query ? (
      <Results
        results={results}
        query={query}
        selected={open?.row.id}
        href={(result) => `${href(result.row.id)}${result.passages.length ? `#${FOUND_ID}` : ""}`}
      />
    ) : sections.length === 0 ? (
      <p className="mu empty">
        {total === 0
          ? "No rows yet. A thread creates the first one through the connector."
          : "Nothing is on you."}
      </p>
    ) : (
      sections.map((section) => (
        <SectionList
          key={section.name}
          section={section}
          startsOpen={onlyMine || sectionOpen(section.name, choices, section.rows.some((row) => row.id === open?.row.id))}
          selected={open?.row.id}
          onlyMine={onlyMine}
          href={href}
          chains={chains}
          sort={sort}
          now={now}
        />
      ))
    );
  return (
    <Shell user={user} onlyMine={onlyMine} searching={query !== null} selected={open?.row.id} onYou={onYou} hasOpen={open !== null || missing}>
      <Live mark={mark} />
      <Split
        width={listWidth}
        hidden={listHidden}
        search={query?.text ?? ""}
        list={
          <>
            <div className="find">
              <SearchBox q={view.q} path={selected === undefined ? "/" : `/r/${encodeURIComponent(selected)}`} onlyMine={onlyMine} />
              {/* What a search found is in its own order, the best match first. */}
              {!query && <SortPicker sort={sort} />}
            </div>
            {list}
          </>
        }
      >
        {open ? (
          <Detail open={open} chain={chain} chainProblem={chainProblem} shown={shown} versions={versions} href={href} backHref={backHref} view={view} query={query} found={found} rowChanged={rowChanged === true} listHidden={listHidden} now={now} />
        ) : (
          <div className="sheet">
            <header className="hd">
              {missing && (
                <Link prefetch={false} className="btn only-m" href={backHref}>
                  ‹ List
                </Link>
              )}
              <ListToggle hidden={listHidden} />
              {missing ? <h2 className="ttl">No such row</h2> : <span className="mu">No row is open</span>}
            </header>
            <div className="scroll">
              {missing ? <p role="alert">There is no row with the id “{selected}”.</p> : total > 0 && <p className="mu">Pick a row in the list to read it here.</p>}
            </div>
          </div>
        )}
      </Split>
    </Shell>
  );
}

/** The time this page is drawn at. Every page is drawn per request, so each has its own. */
const clock = () => Date.now();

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
  chains,
  sort,
  now,
}: {
  section: Section;
  startsOpen: boolean;
  selected?: string;
  onlyMine: boolean;
  href: (id: string) => string;
  chains: Map<string, Chain>;
  sort: SortName;
  now: number;
}) {
  const title = SECTION_TITLE[section.name];
  const lines = ties(section.rows);
  return (
    <details className="section" open={startsOpen}>
      {/* In the view of what is on him every section is open, so a click there is not kept as his choice. */}
      <summary className="sech" data-section={onlyMine ? undefined : section.name}>
        <span className="car" aria-hidden="true" />
        {title} <span className="n">{section.rows.length}</span>
        {section.name !== "live" && section.onYou > 0 && <span className="n">· {section.onYou} on you</span>}
      </summary>
      <div role="list" aria-label={`${title} rows`}>
        {section.rows.map((row, index) => (
          <div role="listitem" aria-level={row.depth + 1} key={row.id}>
            {/* The whole row is the way in: one link around everything, with nothing inside it that looks like a link. */}
            <Link
              prefetch={false}
              href={href(row.id)}
              className={`row${row.depth > 0 ? " sub" : ""}${row.id === selected ? " sel" : ""}`}
              aria-current={row.id === selected ? "true" : undefined}
              style={{ "--depth": row.depth } as React.CSSProperties}
            >
              {row.depth > 0 && (
                <span className="ties" aria-hidden="true">
                  {lines[index].map((tie, level) => (
                    <i key={level} className={tie} />
                  ))}
                </span>
              )}
              <span className="row-t">{row.title}</span>
              <span className="row-m">
                <span className="row-s">
                  <span className={`chip ${tone(row.status)}`}>{row.status}</span>
                </span>
                <span className="row-p">
                  {row.planTotal > 0 && (
                    <>
                      <progress max={row.planTotal} value={row.planDone} aria-label="Plan progress" />{" "}
                      <span className="mu">
                        {row.planDone} of {row.planTotal}
                      </span>
                    </>
                  )}
                </span>
                <span className="row-w mu">
                  <Ago iso={timeShown(row, sort)} now={now} what={timeShown(row, sort) === row.createdAt ? "Made" : "Updated"} />
                </span>
              </span>
              {row.onYou.length > 0 && (
                <span className="oy" title="On you">
                  {row.onYou.length}
                  <span className="vh"> on you</span>
                </span>
              )}
              {chains.has(row.id) && <ChainLine chain={chains.get(row.id)!} />}
              {row.waitingOn && <span className="wait mu">{row.waitingOn}</span>}
              {onlyMine && row.onYou.length > 0 && (
                <ul className="mine">
                  {row.onYou.map((line, at) => (
                    <li key={at}>{line}</li>
                  ))}
                </ul>
              )}
            </Link>
          </div>
        ))}
      </div>
    </details>
  );
}

/** Where a row's merge chain stands, under the row. A chain that is done is behind the row and says nothing here. */
function ChainLine({ chain }: { chain: Chain }) {
  const { state, label, why, done, total } = chainStatus(chain, prName);
  if (state === "done") return null;
  return (
    <span className={`rowc s-${state}`} title={why.join("\n") || undefined}>
      <MiniGraph chain={chain} />
      <span>
        <span className="mu">Merge chain:</span> <b>{label}</b> <span className="mu">· {done} of {total} done</span>
      </span>
    </span>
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
  searching = false,
  selected,
  onYou = 0,
  hasOpen = false,
  children,
}: {
  user: string;
  onlyMine: boolean;
  /** Whether a search has taken the list's place. Neither view is on then, and a click on one ends the search. */
  searching?: boolean;
  selected?: string;
  /** How many lines are on the owner across every row. */
  onYou?: number;
  /** Whether the right side holds a row. A phone shows one side at a time: the row when there is one, the list when not. */
  hasOpen?: boolean;
  children: React.ReactNode;
}) {
  const path = selected ? `/r/${encodeURIComponent(selected)}` : "/";
  return (
    <div className={`bb${hasOpen ? " has-open" : ""}`}>
      <header className="top">
        <h1 className="brand">
          <Link prefetch={false} href="/" aria-label="Backboard">
            <Logo mark={24} />
          </Link>
        </h1>
        <nav className="seg" aria-label="Which rows">
          <Link prefetch={false} href={path} className={`segb${onlyMine || searching ? "" : " on"}`} aria-current={onlyMine || searching ? undefined : "page"}>
            All rows
          </Link>
          <Link prefetch={false} href={`${path}?on=you`} className={`segb${onlyMine && !searching ? " on" : ""}`} aria-current={onlyMine && !searching ? "page" : undefined} title="Only rows with something on you">
            On you
            {onYou > 0 && <span className="oy">{onYou}</span>}
          </Link>
        </nav>
        <span className="grow" />
        <form className="who" method="post" action="/api/auth/sign-out">
          <span className="mu sm hide-m">{user}</span>
          <button className="btn ghost" type="submit">Sign out</button>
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
function Move({ row, move, line, seen, view, label, about }: { row: string; move: OwnerMove["move"]; line?: string; seen?: string; view: View; label: string; about?: string }) {
  return (
    <form className="move" method="post" action="/api/row">
      <input type="hidden" name="row" value={row} />
      {line !== undefined && <input type="hidden" name="line" value={line} />}
      {seen !== undefined && <input type="hidden" name="seen" value={seen} />}
      <ViewFields view={view} />
      <button className="btn" type="submit" name="do" value={move} aria-label={about}>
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
  view,
  query,
  found,
  rowChanged,
  listHidden,
  now,
}: {
  open: RowRead;
  chain: Chain | null;
  chainProblem?: string;
  shown: Doc | null;
  versions: Versions;
  href: (id: string) => string;
  backHref: string;
  view: View;
  query: Query | null;
  /** The place in this row that answers the search best. It gets the id a result links to. */
  found?: Place;
  rowChanged: boolean;
  listHidden: boolean;
  now: number;
}) {
  const { row, doc, above } = open;
  const terms: Term[] = query?.terms ?? [];
  const foundAt = (part: Place["part"]) => (found?.part === part ? found.at : undefined);
  const foundId = (part: Place["part"], at: number) => (foundAt(part) === at ? FOUND_ID : undefined);
  const parts = shown ? splitDoc(shown.body) : null;
  const old = shown !== null && doc !== null && shown.version !== doc.version;
  const mark = row.ownerMark;
  const marked = markStands(row);
  // Newest first: the line he just ticked is the one he may want back.
  const ticked = [...row.ticked].reverse();
  // The doc's sections, for the line of links above it. A doc with one section has nowhere to jump to.
  const headings = parts?.rest ? docHeadings(parts.rest) : [];
  const top = Math.min(...headings.map((heading) => heading.level));
  const contents = headings.filter((heading) => heading.level === top);
  const anchors = new Map(headings.map((heading) => [heading.line, heading.id]));
  const versionHref = (which: number) => `${href(row.id)}${href(row.id).includes("?") ? "&" : "?"}v=${which}`;

  return (
    <article className="sheet" aria-label={row.title}>
      {/* The header stays put while the row scrolls under it: its title, its status and his one move on the whole row. */}
      <header className="hd">
        <Link prefetch={false} className="btn only-m" href={backHref}>
          ‹ List
        </Link>
        <ListToggle hidden={listHidden} />
        <h2 className="ttl">{row.title}</h2>
        <span className={`chip ${tone(row.status)}`}>{row.status}</span>
        {row.archived && <span className="chip t-idle">Archived</span>}
        <span className="grow" />
        {!row.archived && marked && <Move row={row.id} move="not-done" view={view} label="Undo" about="Undo marking this row done" />}
        {/* The mark is made on the row as this page shows it: `seen` is when it last changed. */}
        {!row.archived && !marked && !isDone(row.status) && <Move row={row.id} move="done" seen={row.updatedAt} view={view} label="Mark done" />}
      </header>

      <div className="scroll">
        {rowChanged && (
          <p className="note" role="alert">
            Nothing was marked: this row changed after the page you pressed on was drawn. This is the row as it is now. Mark it done if that still fits.
          </p>
        )}
        <p className="meta sm">
          <span className="mu">
            Updated <LocalTime iso={row.updatedAt} />
            {row.updatedBy && <> by {row.updatedBy}</>}
          </span>
          {row.threadUrl ? <a href={row.threadUrl} rel="noreferrer noopener">Open the thread</a> : <span className="mu">No thread linked</span>}
          {marked && mark && (
            <span className="mu">
              Marked {mark.status} by {mark.by}, <LocalTime iso={mark.at} />
            </span>
          )}
          {above.length > 0 && (
            <span className="mu">
              Reads its own doc and the {above.length === 1 ? "doc" : "docs"} of{" "}
              {above.map((entry, index) => (
                <span key={entry.row.id}>
                  {index > 0 && ", "}
                  <Link prefetch={false} href={href(entry.row.id)}>{entry.row.title}</Link>
                </span>
              ))}
            </span>
          )}
        </p>
        {mark?.overridden && markWrittenOver(row) && (
          <p className="mu sm over">
            {mark.by} marked this row {mark.status}, <LocalTime iso={mark.at} />. {mark.overridden.by ?? "A thread"} set it to {mark.overridden.status}, <LocalTime iso={mark.overridden.at} />.
          </p>
        )}
        {row.waitingOn && (
          <p className="waiting" id={foundId("waiting", 0)}>
            <span className="h">Waiting on</span> <Marked text={row.waitingOn} terms={terms} />
          </p>
        )}

        <section className="blk" aria-labelledby="on-you-h">
          <div className="blk-h">
            <h3 className="h" id="on-you-h">
              On you
              {row.onYou.length > 0 && <span className="oy">{row.onYou.length}</span>}
            </h3>
          </div>
          {row.onYou.length > 0 ? (
            <ul className="box">
              {row.onYou.map((line, index) => (
                <li className="line" key={index} id={foundId("on-you", index)}>
                  <p className="grow">
                    <Marked text={line} terms={terms} />
                  </p>
                  {/* The merge chain's own lines follow the chain, so they are not his to tick. */}
                  {!row.archived && !line.startsWith(CHAIN_ON_YOU_PREFIX) && (
                    <Move row={row.id} move="tick" line={line} view={view} label="Tick off" about={`Tick off: ${line}`} />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mu">Nothing.</p>
          )}
          {ticked.length > 0 && (
            <details className="ticked" open={foundAt("ticked") !== undefined}>
              <summary className="mu sm">Ticked off on the screen ({ticked.length})</summary>
              <ul className="box">
                {ticked.map((entry, index) => (
                  <li className="line" key={entry.line} id={foundId("ticked", ticked.length - 1 - index)}>
                    <p className="grow">
                      <s>
                        <Marked text={entry.line} terms={terms} />
                      </s>{" "}
                      <span className="mu sm">
                        {entry.by}, <LocalTime iso={entry.at} />
                      </span>
                    </p>
                    {!row.archived && <Move row={row.id} move="untick" line={entry.line} view={view} label="Put back" about={`Put back: ${entry.line}`} />}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        {chain && (
          <ChainSection chain={chain} canRun={githubToken() !== null} hasWebhook={webhookSecret() !== null} now={now} problem={chainProblem} view={view} terms={terms} found={foundAt("step")} />
        )}

        {old && shown && doc && (
          <p className="note" role="status">
            You are reading version {shown.version} of this doc. <Link prefetch={false} href={href(row.id)}>Read the newest, version {doc.version}</Link>.
          </p>
        )}

        {parts?.chain != null && (
          <section className="blk" aria-labelledby="pr-chain-h">
            <div className="blk-h">
              <h3 className="h" id="pr-chain-h">
                PR chain
              </h3>
            </div>
            {parts.chain ? <Markdown terms={terms} found={foundAt("chain")}>{parts.chain}</Markdown> : <p className="mu">Empty.</p>}
          </section>
        )}

        {parts?.plan != null && (
          <section className="blk plan" aria-labelledby="plan-h">
            <div className="blk-h">
              <h3 className="h" id="plan-h">
                Plan
              </h3>
              {parts.planTotal > 0 && (
                <>
                  <progress className="lg" max={parts.planTotal} value={parts.planDone} aria-label="Plan progress" />
                  <span className="mu sm">
                    {parts.planDone} of {parts.planTotal} done
                  </span>
                </>
              )}
            </div>
            {parts.plan ? <Markdown terms={terms} found={foundAt("plan")}>{parts.plan}</Markdown> : <p className="mu">Empty.</p>}
          </section>
        )}

        {/* A doc that is only a plan has nothing left to show here. */}
        {(!shown || parts?.rest) && (
          <section className="doc" aria-label="Doc">
            {!shown && <p className="mu">No doc yet.</p>}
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
            {parts?.rest && (
              <Markdown anchors={anchors} terms={terms} found={foundAt("doc")}>
                {parts.rest}
              </Markdown>
            )}
          </section>
        )}

        {shown && (
          <div className="mu sm versions">
            <p>
              Doc version {shown.version}, written <LocalTime iso={shown.writtenAt} />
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
                      <Link key={entry.version} prefetch={false} href={versionHref(entry.version)}>
                        {entry.version}
                      </Link>
                    ),
                  )}
                </p>
              </details>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
