import { cookies } from "next/headers";
import Link from "next/link";

import { Logo } from "@/components/logo";
import { readChain, readChains, type Chain } from "@/lib/chain";
import { chainMap, nextToGo } from "@/lib/chain-map";
import { ConfigError, getDb } from "@/lib/db";
import { designDocVersions, docsByRow, listDesignDocs, readDesignDoc, type DesignDoc, type DesignDocRead } from "@/lib/design-docs";
import { splitDoc } from "@/lib/doc";
import { githubToken } from "@/lib/github";
import { imageIds, imageSizes, type Size } from "@/lib/images";
import { fieldsOf } from "@/lib/front-matter";
import { chainAsks, countOnYou, heldUp, onYouList } from "@/lib/on-you";
import { isHis, planSteps } from "@/lib/plan";
import { COLLAPSED_COOKIE, LIST_HIDDEN_COOKIE, LIST_WIDTH_COOKIE, parseCollapsed, parseListHidden, parseListWidth, parseSections, parseSort, sectionOpen, SECTIONS_COOKIE, SORT_COOKIE } from "@/lib/prefs";
import { repoNames, type Repos } from "@/lib/pull-names";
import { isDone, isLater, SECTION_TITLE, sectionRows, type Section } from "@/lib/sections";
import { parseQuery, type Place, type Result } from "@/lib/search";
import { search } from "@/lib/search-text";
import { liveMark } from "@/lib/live";
import { kin, ties } from "@/lib/nesting";
import { sortRows, timeShown, type SortName } from "@/lib/sort";
import { docAt, docVersions, listRows, readRow, type Doc, type RowRead, type TreeRow } from "@/lib/store";
import { UserError } from "@/lib/user-error";
import { docPath, FOUND_ID, resultPath, rowPath, viewQuery, type Listed, type View } from "@/lib/view";
import { nextTime } from "@/lib/waits";
import { webhookSecret } from "@/lib/webhook";

import { ChainSection } from "./chain";
import { ChainLine } from "./chain-line";
import { ChainMapView } from "./chain-map";
import { DesignDocDetail, DocsList, RowDocs } from "./design-docs";
import { DocText, OldNote, VersionsLine } from "./doc-text";
import { HisStep, Said } from "./his-step";
import { Live } from "./live";
import { Ago, LocalTime } from "./local-time";
import { Markdown } from "./markdown";
import { Move } from "./move";
import { NestedRow } from "./nested-row";
import { OnYouList } from "./on-you";
import { Finder, RowMarks } from "./results";
import { SaveBar } from "./saving";
import { EndLink, Frame, ViewLink, Views } from "./searching";
import { SortPicker } from "./sort-picker";
import { ListToggle, Split } from "./split";
import { tone } from "./tone";
import { Wake } from "./wake";

type Props = {
  user: string;
  /** The id of the open row, if any. */
  selected?: string;
  /** The id of the open design doc, if any. It takes the row's place on the screen. */
  openDoc?: string;
  /** What the list shows, and what he is searching for. */
  view: View;
  /** An earlier version of the open row or doc to show instead of the newest. */
  version?: number;
  /** What went wrong with the last press of a merge chain button, if anything. */
  chainProblem?: string;
  /** The last press of Mark done or Undo did nothing, because the row had changed since the page was drawn. */
  rowChanged?: boolean;
};

type Versions = Awaited<ReturnType<typeof docVersions>>;

/**
 * The one screen: every row in a list on the left, the open row on the right, and a divider
 * between them that drags. Each side scrolls on its own. It shows what is stored. What it can
 * change is small and the owner's own: a row's merge chain (start it, stop it, read GitHub again),
 * and his side of a row: tick his steps of the plan with a note or without (./saving), mark the row
 * Done, and undo either. Each of these saves a new version of the row's file.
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
 * until a row is opened from it. In the view of the docs it is every row that has any, with its docs
 * (./design-docs). A doc opens in the place of the row it belongs to.
 *
 * A search takes the list's place with what it found, over every row whatever the list was narrowed
 * to, and its words are marked in the open row. It runs in the browser on each key (./searching).
 * The server searches too, for a page whose address has a search: to show what it finds until the
 * browser can, and to know the place in the open row that answers it.
 */
export async function Board({ user, selected, openDoc, view, version, chainProblem, rowChanged }: Props) {
  const query = parseQuery(view.q);
  let rows: TreeRow[];
  let open: (RowRead & { shown: Doc }) | null = null;
  let chain: Chain | null = null;
  let chains: Map<string, Chain>;
  let versions: Versions = [];
  let design: (DesignDocRead & { rowTitle: string; versions: Awaited<ReturnType<typeof designDocVersions>> }) | null = null;
  let docs: Map<string, DesignDoc[]>;
  let images: ReadonlyMap<string, Size> = new Map();
  let results: Result[] = [];
  let missing = false;
  const mark = liveMark(); // taken before the rows are read: see lib/live

  try {
    const db = await getDb();
    rows = await listRows(db);
    chains = await readChains(db);
    docs = docsByRow(await listDesignDocs(db));
    if (query) results = await search(db, query);
    try {
      if (selected !== undefined) {
        const read = await readRow(db, selected);
        const older = version === undefined ? null : await docAt(db, read.row.id, version);
        open = { ...read, shown: older ?? read.doc };
      } else if (openDoc !== undefined) {
        const read = await readDesignDoc(db, openDoc, version);
        const { row } = await readRow(db, read.doc.rowId);
        design = { ...read, rowTitle: row.title, versions: await designDocVersions(db, openDoc) };
        images = await imageSizes(db, imageIds(read.shown.body));
      }
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      missing = true;
    }
    if (open) {
      chain = await readChain(db, open.row.id);
      versions = await docVersions(db, open.row.id);
      images = await imageSizes(db, imageIds(open.shown.body));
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
  // What is open: a row, or a doc, which the list shows by its row.
  const at = open?.row.id ?? design?.doc.rowId;
  const here = open ? rowPath(open.row.id) : design ? docPath(design.doc.id) : undefined;
  // The place in it that answers the search best. It is a place in the newest version.
  const newest = (open ?? design)?.shown.version === (open?.doc ?? design?.doc)?.version;
  const found = newest ? results.find((result) => resultPath(result) === here)?.passages[0]?.place : undefined;

  const repos = repoNames([...chains.values()].flatMap((each) => each.steps.map((step) => step.repo)));

  const list =
    total === 0 ? (
      <p className="mu empty">No rows yet. A thread creates the first one through the connector.</p>
    ) : view.list === "chains" ? (
      <ChainMapView map={chainMap(sorted, chains, now)} selected={at} canRun={githubToken() !== null} now={now} />
    ) : view.list === "you" ? (
      <OnYouList list={mine} repos={repos} choices={choices} selected={at} href={href} sort={sort} now={now} />
    ) : view.list === "docs" ? (
      <DocsList rows={sorted} docs={docs} selected={design?.doc.id} now={now} />
    ) : (
      sectionRows(sorted, countOf).map((section) => (
        <SectionList
          key={section.name}
          section={section}
          startsOpen={sectionOpen(section.name, choices, section.rows.some((row) => row.id === at))}
          collapsed={collapsed}
          selected={at}
          countOf={countOf}
          href={href}
          chains={chains}
          sort={sort}
          now={now}
        />
      ))
    );
  return (
    <Shell user={user} list={view.list} path={here} onYou={mine.count} hasOpen={here !== undefined || missing}>
      <Live mark={mark} />
      {wake !== null && <Wake drawn={now} ms={wake - now} />}
      <Split
        width={listWidth}
        hidden={listHidden}
        view={view.list}
        solo={view.list === "chains" && here === undefined && !missing}
        list={
          <Finder drawn={{ q: view.q, results }} selected={here} order={view.list !== "chains" && <SortPicker sort={sort} />}>
            {list}
          </Finder>
        }
      >
        {design ? (
          <DesignDocDetail {...design} images={images} repos={repos} found={found} listHidden={listHidden} now={now} />
        ) : open ? (
          <Detail open={open} docs={docs.get(open.row.id) ?? []} chain={chain} chainProblem={chainProblem} versions={versions} images={images} repos={repos} found={found} rowChanged={rowChanged === true} listHidden={listHidden} now={now} />
        ) : (
          <div className="sheet">
            <header className="hd">
              {missing && (
                <ViewLink className="btn only-m" path="/">
                  ‹ List
                </ViewLink>
              )}
              <ListToggle hidden={listHidden} />
              {missing ? <h2 className="ttl">No such {openDoc === undefined ? "row" : "doc"}</h2> : <span className="mu">No row is open</span>}
            </header>
            <div className="scroll">
              {missing ? <p role="alert">{openDoc === undefined ? `There is no row with the id “${selected}”.` : `There is no doc with the id “${openDoc}”${version === undefined ? "" : `, or it has no version ${version}`}.`}</p> : total > 0 && <p className="mu">Pick a row in the list to read it here.</p>}
            </div>
          </div>
        )}
      </Split>
      <SaveBar />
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
  path = "/",
  onYou = 0,
  hasOpen = false,
  children,
}: {
  user: string;
  list: Listed;
  /** Where the open row or doc is. */
  path?: string;
  /** How many things are on the owner across every row. */
  onYou?: number;
  /** Whether the right side holds a row or a doc. A phone shows one side at a time: the row when there is one, the list when not. */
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
        <Views path={path} onYou={onYou} />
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
  docs,
  chain,
  chainProblem,
  versions,
  images,
  repos,
  found,
  rowChanged,
  listHidden,
  now,
}: {
  /** The row, and the version of its file to show. */
  open: RowRead & { shown: Doc };
  /** The docs beside its file. */
  docs: DesignDoc[];
  chain: Chain | null;
  chainProblem?: string;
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
  const { row, doc, shown, above } = open;
  const foundAt = (part: Place["part"]) => (found?.part === part ? found.at : undefined);
  const parts = splitDoc(shown.body);
  const old = shown.version !== doc.version;
  // An earlier version shows the row as it was. The ones from before a row's fields were in its file do not have them.
  const { title, status, waitingOn, threadUrl, archived } = (old && fieldsOf(shown.body)) || row;
  const still = old || archived;
  const his = planSteps(shown.body).filter(isHis);
  const [asks, done] = [his.filter((step) => !step.done), his.filter((step) => step.done)];
  // What a chain asks of him is not in the plan. Its button is right under the box.
  const toStart = !still && chain !== null && chainAsks(row, chain, now) === "now";
  const held = still || !chain ? [] : heldUp(chain);
  const onYou = asks.length + held.length + (toStart ? 1 : 0);
  const path = rowPath(row.id);

  return (
    <article className="sheet" aria-label={title}>
      <RowMarks drawn={now} />
      {/* The header stays put while the row scrolls under it: its title, its status and his moves on the whole row. */}
      <header className="hd">
        <ViewLink className="btn only-m" path="/">
          ‹ List
        </ViewLink>
        <ListToggle hidden={listHidden} />
        <h2 className="ttl">{title}</h2>
        <span className={`chip ${tone(status)}`}>{status}</span>
        {archived && <span className="chip t-idle">Archived</span>}
        <span className="grow" />
        {!still && doc.made === "owner" && <Move row={row.id} move="undo" seen={doc.version} label="Undo" about="Undo what you last saved on this row" />}
        {!still && !isDone(status) && <Move row={row.id} move="done" seen={doc.version} label="Mark done" />}
      </header>

      <div className="scroll">
        {rowChanged && (
          <p className="note" role="alert">
            Nothing was done: this row changed after the page you pressed on was drawn. This is the row as it is now. Press again if that still fits.
          </p>
        )}
        {old && <OldNote what="row" path={path} shown={shown} newest={doc.version} />}
        <p className="meta sm">
          <span className="mu">
            Updated <LocalTime iso={row.updatedAt} />
            {row.updatedBy && <> by {row.updatedBy}</>}
          </span>
          {threadUrl ? <a href={threadUrl} rel="noreferrer noopener">Open the thread</a> : <span className="mu">No thread linked</span>}
          {above.length > 0 && (
            <span className="mu">
              Reads its own file and the {above.length === 1 ? "file" : "files"} of{" "}
              {above.map((entry, index) => (
                <span key={entry.row.id}>
                  {index > 0 && ", "}
                  <ViewLink path={rowPath(entry.row.id)}>{entry.row.title}</ViewLink>
                </span>
              ))}
            </span>
          )}
        </p>
        {waitingOn && (
          <p className="waiting" id={foundAt("waiting") === 0 ? FOUND_ID : undefined}>
            <span className="h">Waiting on</span> <span data-words>{waitingOn}</span>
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
                <Said>
                  <b className="kind">Press</b> The merge chain below is ready to start.
                </Said>
              )}
              {held.map((line) => (
                <Said key={line}>{line}</Said>
              ))}
              {asks.map((step) => (
                <HisStep key={step.key} row={row.id} step={step} repos={repos} still={still} />
              ))}
            </ul>
          ) : (
            <p className="mu">Nothing.</p>
          )}
          {done.length > 0 && (
            <details className="ticked">
              <summary className="mu sm">Ticked ({done.length})</summary>
              <ul className="box">
                {done.map((step) => (
                  <HisStep key={step.key} row={row.id} step={step} done repos={repos} still={still} />
                ))}
              </ul>
            </details>
          )}
        </section>

        {chain && (
          <ChainSection chain={chain} canRun={githubToken() !== null} hasWebhook={webhookSecret() !== null} now={now} problem={chainProblem} found={foundAt("step")} foundWait={foundAt("wait")} />
        )}

        {parts.plan !== null && (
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

        {docs.length > 0 && <RowDocs docs={docs} now={now} />}

        {/* A doc that is only a plan has nothing left to show here. */}
        {parts.rest && (
          <DocText images={images} repos={repos} found={foundAt("doc")}>
            {parts.rest}
          </DocText>
        )}

        <VersionsLine path={path} shown={shown} versions={versions} old={old} />
      </div>
    </article>
  );
}
