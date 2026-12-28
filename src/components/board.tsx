import { cookies } from "next/headers";
import Link from "next/link";

import { Logo } from "@/components/logo";
import { lineKey } from "@/lib/asks";
import { readChain, readChains, type Chain } from "@/lib/chain";
import { chainMap, nextToGo } from "@/lib/chain-map";
import { ConfigError, getDb } from "@/lib/db";
import { docHeadings, splitDoc } from "@/lib/doc";
import { githubToken } from "@/lib/github";
import { imageIds, imageSizes, type Size } from "@/lib/images";
import { chainAsks, countOnYou, onYouList } from "@/lib/on-you";
import { COLLAPSED_COOKIE, LIST_HIDDEN_COOKIE, LIST_WIDTH_COOKIE, parseCollapsed, parseListHidden, parseListWidth, parseSections, parseSort, sectionOpen, SECTIONS_COOKIE, SORT_COOKIE } from "@/lib/prefs";
import { repoNames, type Repos } from "@/lib/pull-names";
import { isDone, isLater, SECTION_TITLE, sectionRows, type Section } from "@/lib/sections";
import { parseQuery, type Place, type Result } from "@/lib/search";
import { search } from "@/lib/search-text";
import { liveMark } from "@/lib/live";
import { kin, ties } from "@/lib/nesting";
import { sortRows, timeShown, type SortName } from "@/lib/sort";
import { docAt, docVersions, listRows, markStands, markWrittenOver, readRow, UserError, type Doc, type RowRead, type TreeRow } from "@/lib/store";
import { justTicked } from "@/lib/ticked";
import { FOUND_ID, viewQuery, type Listed, type View } from "@/lib/view";
import { nextTime } from "@/lib/waits";
import { webhookSecret } from "@/lib/webhook";

import { AskLine } from "./ask-line";
import { ChainSection } from "./chain";
import { ChainLine } from "./chain-line";
import { ChainMapView } from "./chain-map";
import { Live } from "./live";
import { Ago, LocalTime } from "./local-time";
import { Markdown } from "./markdown";
import { Move } from "./move";
import { NestedRow } from "./nested-row";
import { OnYouList } from "./on-you";
import { Finder, RowMarks } from "./results";
import { EndLink, Frame, ViewLink, Views } from "./searching";
import { SortPicker } from "./sort-picker";
import { ListToggle, Split } from "./split";
import { tone } from "./tone";
import { Wake } from "./wake";

type Props = {
  user: string;
  /** The id of the row whose doc is open, if any. */
  selected?: string;
  /** What the list shows, and what he is searching for. */
  view: View;
  /** An earlier version of the open row's doc to show instead of the newest. */
  version?: number;
  /** What went wrong with the last press of a merge chain button, if anything. */
  chainProblem?: string;
  /** The last press of Mark done was not made, because the row had changed since the page was drawn. */
  rowChanged?: boolean;
  /** Which line he just ticked off in the list of what is on him (see lib/ticked). */
  tickedOn?: string;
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
 * way he last left it, but for one thing: the section that holds the open row is open. A row with
 * rows under it can be collapsed (./nested-row), and stays so until he expands it: when the open
 * row is under it, it is shaded in that row's place.
 *
 * In the view of what is on him, the list is not of rows but of what they ask (./on-you). In the
 * view of the merge chains it is one graph of them all (./chain-map), which has the whole screen
 * until a row is opened from it.
 *
 * A search takes the list's place with what it found, over every row whatever the list was narrowed
 * to, and its words are marked in the open row. It runs in the browser on each key (./searching).
 * The server searches too, for a page whose address has a search: to show what it finds until the
 * browser can, and to know the place in the open row that answers it.
 */
export async function Board({ user, selected, view, version, chainProblem, rowChanged, tickedOn }: Props) {
  const query = parseQuery(view.q);
  let rows: TreeRow[];
  let open: RowRead | null = null;
  let chain: Chain | null = null;
  let chains: Map<string, Chain>;
  let shown: Doc | null = null;
  let versions: Versions = [];
  let images: ReadonlyMap<string, Size> = new Map();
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
      if (shown) images = await imageSizes(db, imageIds(shown.body));
    }
  } catch (error) {
    if (error instanceof ConfigError) {
      return (
        <Shell user={user} list={view.list}>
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
  const collapsed = parseCollapsed(jar.get(COLLAPSED_COOKIE)?.value);
  const sort = parseSort(jar.get(SORT_COOKIE)?.value);
  const now = clock();

  const wakes = [nextTime(chains.values(), now), view.list === "chains" ? nextToGo(chains.values(), now) : null].filter((time) => time !== null);
  const wake = wakes.length ? Math.min(...wakes) : null;

  const total = rows.length;
  const countOf = (row: TreeRow) => countOnYou(row, chains.get(row.id), now);
  const sorted = sortRows(rows, sort, countOf);
  const mine = onYouList(sorted, chains, now);
  // The list is what he sees when he is not searching, so its links have no search to keep.
  const href = (id: string) => `${rowPath(id)}${viewQuery({ list: view.list, q: "" })}`;
  // The place in the open row that answers the search best. It is a place in the newest doc.
  const found = shown === (open?.doc ?? null) ? results.find((result) => result.row.id === open?.row.id)?.passages[0]?.place : undefined;

  const repos = repoNames([...chains.values()].flatMap((each) => each.steps.map((step) => step.repo)));

  const list =
    total === 0 ? (
      <p className="mu empty">No rows yet. A thread creates the first one through the connector.</p>
    ) : view.list === "chains" ? (
      <ChainMapView map={chainMap(sorted, chains, now)} selected={open?.row.id} canRun={githubToken() !== null} now={now} />
    ) : view.list === "you" ? (
      <OnYouList list={mine} ticked={justTicked(rows, tickedOn)} choices={choices} selected={open?.row.id} href={href} sort={sort} now={now} />
    ) : (
      sectionRows(sorted, countOf).map((section) => (
        <SectionList
          key={section.name}
          section={section}
          startsOpen={sectionOpen(section.name, choices, section.rows.some((row) => row.id === open?.row.id))}
          collapsed={collapsed}
          selected={open?.row.id}
          countOf={countOf}
          href={href}
          chains={chains}
          sort={sort}
          now={now}
        />
      ))
    );
  return (
    <Shell user={user} list={view.list} selected={open?.row.id} onYou={mine.count} hasOpen={open !== null || missing}>
      <Live mark={mark} />
      {wake !== null && <Wake drawn={now} ms={wake - now} />}
      <Split
        width={listWidth}
        hidden={listHidden}
        view={view.list}
        solo={view.list === "chains" && !open && !missing}
        list={
          <Finder drawn={{ q: view.q, results }} selected={open?.row.id} order={view.list !== "chains" && <SortPicker sort={sort} />}>
            {list}
          </Finder>
        }
      >
        {open ? (
          <Detail open={open} chain={chain} chainProblem={chainProblem} shown={shown} versions={versions} images={images} repos={repos} found={found} rowChanged={rowChanged === true} listHidden={listHidden} now={now} />
        ) : (
          <div className="sheet">
            <header className="hd">
              {missing && (
                <ViewLink className="btn only-m" path="/">
                  ‹ List
                </ViewLink>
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

const rowPath = (id: string) => `/r/${encodeURIComponent(id)}`;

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
  collapsed,
  selected,
  countOf,
  href,
  chains,
  sort,
  now,
}: {
  section: Section;
  startsOpen: boolean;
  /** The ids of the rows he collapsed. */
  collapsed: ReadonlySet<string>;
  selected?: string;
  /** How many things a row has on the owner. */
  countOf: (row: TreeRow) => number;
  href: (id: string) => string;
  chains: Map<string, Chain>;
  sort: SortName;
  now: number;
}) {
  const title = SECTION_TITLE[section.name];
  const lines = ties(section.rows);
  const kins = kin(section.rows);
  return (
    <details className="section" open={startsOpen}>
      <summary className="sech" data-section={section.name}>
        <span className="car" aria-hidden="true" />
        {title} <span className="n">{section.rows.length}</span>
        {section.name !== "live" && section.onYou > 0 && <span className="n">· {section.onYou} on you</span>}
      </summary>
      <div role="list" aria-label={`${title} rows`}>
        {section.rows.map((row, index) => {
          const { above, under } = kins[index];
          const ids = above.map((other) => other.id);
          const onYou = countOf(row);
          const inside = under.reduce((sum, other) => sum + countOf(other), 0);
          const holds = under.some((other) => other.id === selected);
          return (
            <NestedRow
              key={row.id}
              id={row.id}
              title={row.title}
              depth={row.depth}
              above={ids}
              parent={under.length > 0}
              drawn={{ collapsed: collapsed.has(row.id), hidden: ids.some((id) => collapsed.has(id)) }}
            >
              {/* The whole row is the way in: one link around everything, with nothing inside it that looks like a link. */}
              <Link
                prefetch={false}
                href={href(row.id)}
                className={`row${row.depth > 0 ? " sub" : ""}${row.id === selected ? " sel" : ""}${holds ? " holds" : ""}`}
                aria-current={row.id === selected ? "true" : undefined}
              >
                {row.depth > 0 && (
                  <span className="ties" aria-hidden="true">
                    {lines[index].map((tie, level) => (
                      <i key={level} className={tie} />
                    ))}
                  </span>
                )}
                <span className="row-t">
                  {row.title}
                  {under.length > 0 && <span className="put mu"> {putAway(under)}</span>}
                </span>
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
                {onYou > 0 && <OnYouCount count={onYou} className={inside > 0 ? "own" : undefined} />}
                {inside > 0 && <OnYouCount count={onYou + inside} className="put" title={`On you, ${onYou > 0 ? "here and " : ""}in the rows under it`} />}
                {chains.has(row.id) && <ChainLine chain={chains.get(row.id)!} now={now} />}
                {row.waitingOn && <span className="wait mu">{row.waitingOn}</span>}
              </Link>
            </NestedRow>
          );
        })}
      </div>
    </details>
  );
}

/** What a collapsed row says of the rows under it: how many there are, and how many of them are neither done nor for later. */
function putAway(under: TreeRow[]): string {
  const live = under.filter((row) => !isDone(row.status) && !isLater(row.status)).length;
  return `${under.length} ${under.length === 1 ? "row" : "rows"}${live > 0 ? `, ${live} live` : ""}`;
}

/** How many things are on the owner. A row with some under it has two: its own, and all of them for when it is collapsed. */
function OnYouCount({ count, className, title = "On you" }: { count: number; className?: string; title?: string }) {
  return (
    <span className={`oy${className ? ` ${className}` : ""}`} title={title}>
      {count}
      <span className="vh"> on you</span>
    </span>
  );
}

function Shell({
  user,
  list,
  selected,
  onYou = 0,
  hasOpen = false,
  children,
}: {
  user: string;
  list: Listed;
  selected?: string;
  /** How many things are on the owner across every row. */
  onYou?: number;
  /** Whether the right side holds a row. A phone shows one side at a time: the row when there is one, the list when not. */
  hasOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Frame list={list} className={`bb${hasOpen ? " has-open" : ""}`}>
      <header className="top">
        <h1 className="brand">
          <EndLink href="/" aria-label="Backboard">
            <Logo mark={24} />
          </EndLink>
        </h1>
        <Views path={selected === undefined ? "/" : rowPath(selected)} onYou={onYou} />
        <span className="grow" />
        <form className="who" method="post" action="/api/auth/sign-out">
          <span className="mu sm hide-m">{user}</span>
          <button className="btn ghost" type="submit">Sign out</button>
        </form>
      </header>
      {children}
    </Frame>
  );
}

function Detail({
  open,
  chain,
  chainProblem,
  shown,
  versions,
  images,
  repos,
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
  /** The stored images the doc shows, by id. */
  images: ReadonlyMap<string, Size>;
  /** The repositories whose pull requests the doc can name. */
  repos: Repos;
  /** The place in this row that answers the search best. It gets the id a result links to. */
  found?: Place;
  rowChanged: boolean;
  listHidden: boolean;
  now: number;
}) {
  const { row, doc, above } = open;
  const foundAt = (part: Place["part"]) => (found?.part === part ? found.at : undefined);
  const foundId = (part: Place["part"], at: number) => (foundAt(part) === at ? FOUND_ID : undefined);
  const parts = shown ? splitDoc(shown.body) : null;
  const old = shown !== null && doc !== null && shown.version !== doc.version;
  const mark = row.ownerMark;
  // A chain that is his to start is on him without a line that says so. Its button is right under the box.
  const toStart = !row.archived && chain !== null && chainAsks(row, chain, now) === "now";
  const onYou = row.onYou.length + (toStart ? 1 : 0);
  const marked = markStands(row);
  // Newest first: the line he just ticked is the one he may want back.
  const ticked = [...row.ticked].reverse();
  // The doc's sections, for the line of links above it. A doc with one section has nowhere to jump to.
  const headings = parts?.rest ? docHeadings(parts.rest) : [];
  const top = Math.min(...headings.map((heading) => heading.level));
  const contents = headings.filter((heading) => heading.level === top);
  const anchors = new Map(headings.map((heading) => [heading.line, heading.id]));
  const path = rowPath(row.id);

  return (
    <article className="sheet" aria-label={row.title}>
      <RowMarks drawn={now} />
      {/* The header stays put while the row scrolls under it: its title, its status and his one move on the whole row. */}
      <header className="hd">
        <ViewLink className="btn only-m" path="/">
          ‹ List
        </ViewLink>
        <ListToggle hidden={listHidden} />
        <h2 className="ttl">{row.title}</h2>
        <span className={`chip ${tone(row.status)}`}>{row.status}</span>
        {row.archived && <span className="chip t-idle">Archived</span>}
        <span className="grow" />
        {!row.archived && marked && <Move row={row.id} move="not-done" label="Undo" about="Undo marking this row done" />}
        {/* The mark is made on the row as this page shows it: `seen` is when it last changed. */}
        {!row.archived && !marked && !isDone(row.status) && <Move row={row.id} move="done" seen={row.updatedAt} label="Mark done" />}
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
                  <ViewLink path={rowPath(entry.row.id)}>{entry.row.title}</ViewLink>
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
            <span className="h">Waiting on</span> <span data-words>{row.waitingOn}</span>
          </p>
        )}

        <section className="blk" aria-labelledby="on-you-h">
          <div className="blk-h">
            <h3 className="h" id="on-you-h">
              On you
              {onYou > 0 && <span className="oy">{onYou}</span>}
            </h3>
          </div>
          {onYou > 0 ? (
            <ul className="box">
              {toStart && (
                <li className="line">
                  <p className="grow">
                    <b className="kind">Press</b> The merge chain below is ready to start.
                  </p>
                </li>
              )}
              {row.onYou.map((line, index) => (
                <AskLine key={lineKey(row.onYou, index)} row={row.id} line={line} still={row.archived} id={foundId("on-you", index)} />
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
                      <s data-words>{entry.line}</s>{" "}
                      <span className="mu sm">
                        {entry.by}, <LocalTime iso={entry.at} />
                      </span>
                    </p>
                    {!row.archived && <Move row={row.id} move="untick" line={entry.line} label="Put back" about={`Put back: ${entry.line}`} />}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>

        {chain && (
          <ChainSection chain={chain} canRun={githubToken() !== null} hasWebhook={webhookSecret() !== null} now={now} problem={chainProblem} found={foundAt("step")} foundWait={foundAt("wait")} />
        )}

        {old && shown && doc && (
          <p className="note" role="status">
            You are reading version {shown.version} of this doc. <ViewLink path={path}>Read the newest, version {doc.version}</ViewLink>.
          </p>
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
            {parts.plan ? <Markdown images={images} repos={repos} found={foundAt("plan")}>{parts.plan}</Markdown> : <p className="mu">Empty.</p>}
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
              <Markdown images={images} anchors={anchors} repos={repos} found={foundAt("doc")}>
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
                      <ViewLink key={entry.version} path={path} version={entry.version}>
                        {entry.version}
                      </ViewLink>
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
