"use client";

import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { clampListWidth, LIST_HIDDEN_COOKIE, LIST_WIDTH, LIST_WIDTH_COOKIE, parseListHidden, parseListWidth, parseSections, SECTIONS_COOKIE, sectionsValue, type Fold } from "@/lib/prefs";
import type { Listed } from "@/lib/view";

/**
 * The screen's two panes: the list, a divider that drags, and the open row. All this holds is how
 * he laid the screen out: the list's width, whether the list is hidden, where he scrolled it to and
 * which sections he opened (the rows he collapsed are in ./nested-row). What the rows and the chains
 * say is drawn by the server.
 *
 * The server draws every page from the cookies these are kept in, so a page loads the way he left
 * it. Every click on a row draws the whole screen again, so nothing kept only in the page itself
 * would last.
 */

type Layout = { width: number; hidden: boolean };

// The layout as it is now in this tab: read from the cookies once, then kept here.
let layout: Layout | null = null;
const watchers = new Set<() => void>();

const YEAR = 60 * 60 * 24 * 365;
const scrollKey = (view: Listed) => `bb_list_scroll_${view}`;
const LIST_ID = "list-pane";
/** How wide the divider is, in pixels. The stylesheet says the same. */
const DIVIDER = 11;
/** How far one press of an arrow key moves the divider, in pixels. */
const KEY_STEP = 24;

export function readCookie(name: string): string | undefined {
  const found = document.cookie.split("; ").find((part) => part.startsWith(`${name}=`));
  return found?.slice(name.length + 1);
}

export function writeCookie(name: string, value: string): void {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${value}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure}`;
}

function current(): Layout {
  layout ??= { width: parseListWidth(readCookie(LIST_WIDTH_COOKIE)), hidden: parseListHidden(readCookie(LIST_HIDDEN_COOKIE)) };
  return layout;
}

/** `keep` writes the cookie. A drag changes the width many times and keeps it once, when it ends. */
function change(next: Partial<Layout>, keep: boolean): void {
  layout = { ...current(), ...next };
  if (keep) {
    writeCookie(LIST_WIDTH_COOKIE, String(layout.width));
    writeCookie(LIST_HIDDEN_COOKIE, layout.hidden ? "1" : "0");
  }
  for (const tell of watchers) tell();
}

function watch(tell: () => void): () => void {
  watchers.add(tell);
  return () => watchers.delete(tell);
}

const widthNow = () => current().width;
const hiddenNow = () => current().hidden;

function rememberSection(name: Fold, open: boolean): void {
  writeCookie(SECTIONS_COOKIE, sectionsValue({ ...parseSections(readCookie(SECTIONS_COOKIE)), [name]: open }));
}

// A browser may refuse session storage. The list then starts at its top, which is all that is lost.
function scrolledTo(view: Listed): number {
  try {
    return Number(window.sessionStorage.getItem(scrollKey(view))) || 0;
  } catch {
    return 0;
  }
}

function rememberScroll(view: Listed, top: number): void {
  try {
    window.sessionStorage.setItem(scrollKey(view), String(Math.round(top)));
  } catch {
    // Nothing to do: see above.
  }
}

/** A list in a new order, or of another search, is read from its top, not from where the old one was scrolled to. */
export function listToTop(): void {
  document.getElementById(LIST_ID)?.scrollTo({ top: 0 });
}

type Props = {
  /** The list's width and whether it is hidden, as the cookies said when the server drew the page. */
  width: number;
  hidden: boolean;
  /** What the list shows. Each has its own place it was scrolled to. */
  view: Listed;
  /** The list has the whole screen: nothing is open beside it. */
  solo: boolean;
  list: React.ReactNode;
  /** The open row. */
  children: React.ReactNode;
};

export function Split({ width: drawnWidth, hidden: drawnHidden, view, solo, list, children }: Props) {
  const width = useSyncExternalStore(watch, widthNow, () => drawnWidth);
  const hidden = useSyncExternalStore(watch, hiddenNow, () => drawnHidden) && !solo;
  const main = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);

  // Put the list back where he had scrolled it, before the page is painted. If the open row is
  // still out of sight after that (he came by a link, not by the list), bring it into view.
  useLayoutEffect(() => {
    const el = pane.current;
    if (!el || hidden || el.clientHeight === 0) return;
    el.scrollTop = scrolledTo(view);
    // While he searches, the list is still in the page behind what was found, with the open row in it.
    // When the open row is under a collapsed one, that one stands for it.
    el.querySelector('[aria-current="true"]:not([hidden] *), [data-collapsed]:not([hidden], [hidden] *) > .holds')?.scrollIntoView({ block: "nearest" });
  }, [hidden, view]);

  /** A width the list may have in the window as it is now. */
  const fit = (wanted: number) => clampListWidth(wanted, main.current ? main.current.clientWidth - DIVIDER : undefined);
  /** How wide the list is drawn. In a window too small for the width he chose it is narrower, and a move starts from what he sees. */
  const drawn = () => (pane.current ? Math.round(pane.current.getBoundingClientRect().width) : width);

  function dragFrom(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    drag.current = { x: event.clientX, width: drawn() };
    event.currentTarget.setPointerCapture(event.pointerId);
    // Nothing on the page is selected while the divider moves.
    event.preventDefault();
    event.currentTarget.focus();
  }

  function dragTo(event: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    change({ width: fit(drag.current.width + event.clientX - drag.current.x) }, false);
  }

  function dragEnd() {
    if (!drag.current) return;
    drag.current = null;
    change({}, true);
  }

  function keyed(event: React.KeyboardEvent<HTMLDivElement>) {
    const to =
      event.key === "ArrowLeft" ? drawn() - KEY_STEP
      : event.key === "ArrowRight" ? drawn() + KEY_STEP
      : event.key === "Home" ? LIST_WIDTH.min
      : event.key === "End" ? LIST_WIDTH.max
      : null;
    if (to === null) return;
    event.preventDefault();
    change({ width: fit(to) }, true);
  }

  /** A click on a section's line opens or closes it. What he chose is kept, so the next page draws it the same. */
  function clicked(event: React.MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const line = event.target.closest<HTMLElement>("summary[data-section]");
    const section = line?.parentElement;
    if (!line || !(section instanceof HTMLDetailsElement)) return;
    // The click has not changed the section yet: it will be the opposite of what it is.
    rememberSection(line.dataset.section as Fold, !section.open);
  }

  return (
    <div ref={main} className={`main${hidden ? " list-hidden" : ""}${solo ? " solo" : ""}`}>
      <div
        ref={pane}
        id={LIST_ID}
        className="pane-list"
        style={{ width }}
        onClick={clicked}
        onScroll={(event) => {
          // A pane that is not shown reports the top, which is not where he left it.
          if (event.currentTarget.clientHeight > 0) rememberScroll(view, event.currentTarget.scrollTop);
        }}
      >
        {list}
      </div>
      <div
        className="grip"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-controls={LIST_ID}
        aria-label="Width of the list"
        aria-valuemin={LIST_WIDTH.min}
        aria-valuemax={LIST_WIDTH.max}
        aria-valuenow={width}
        title="Drag to resize the list. Double-click to put it back."
        onPointerDown={dragFrom}
        onPointerMove={dragTo}
        onPointerUp={dragEnd}
        onPointerCancel={dragEnd}
        onLostPointerCapture={dragEnd}
        onKeyDown={keyed}
        onDoubleClick={() => change({ width: fit(LIST_WIDTH.start) }, true)}
      />
      <div className="pane-row">{children}</div>
    </div>
  );
}

/** The button in the open row's header that hides the list, or brings it back. */
export function ListToggle({ hidden: drawnHidden }: { hidden: boolean }) {
  const hidden = useSyncExternalStore(watch, hiddenNow, () => drawnHidden);
  return (
    <button type="button" className={`btn hide-m${hidden ? "" : " ghost"}`} aria-controls={LIST_ID} aria-expanded={!hidden} onClick={() => change({ hidden: !hidden }, true)}>
      {hidden ? "Show list" : "Hide list"}
    </button>
  );
}
