"use client";

import { useSyncExternalStore } from "react";

import { COLLAPSED_COOKIE, collapsedValue, parseCollapsed } from "@/lib/prefs";

import { readCookie, writeCookie } from "./split";

/**
 * A row of the list, with the button that collapses the rows under it. The server draws the row
 * itself. All this holds is which rows he collapsed, so a press answers at once, without the server.
 * They are kept in a cookie, so the next page is drawn the same way.
 */

// The rows collapsed in this tab: read from the cookie once, then kept here.
let collapsed: ReadonlySet<string> | null = null;
const watchers = new Set<() => void>();

const collapsedNow = () => (collapsed ??= parseCollapsed(readCookie(COLLAPSED_COOKIE)));

function watch(tell: () => void): () => void {
  watchers.add(tell);
  return () => watchers.delete(tell);
}

function collapse(id: string, away: boolean): void {
  // From the cookie and not from this tab's own set, so what he did in another tab since is kept.
  const next = new Set(parseCollapsed(readCookie(COLLAPSED_COOKIE)));
  if (away) next.add(id);
  else next.delete(id);
  collapsed = next;
  writeCookie(COLLAPSED_COOKIE, collapsedValue(next));
  for (const tell of watchers) tell();
}

type Props = {
  id: string;
  title: string;
  depth: number;
  /** The ids of the rows above it. It is out of sight while any of them is collapsed. */
  above: string[];
  /** Whether it has rows under it. */
  parent: boolean;
  /** Whether it is collapsed and whether it is out of sight, as the cookie said when the server drew the page. */
  drawn: { collapsed: boolean; hidden: boolean };
  /** The row. */
  children: React.ReactNode;
};

export function NestedRow({ id, title, depth, above, parent, drawn, children }: Props) {
  const shut = useSyncExternalStore(watch, () => collapsedNow().has(id), () => drawn.collapsed) && parent;
  const hidden = useSyncExternalStore(watch, () => above.some((other) => collapsedNow().has(other)), () => drawn.hidden);
  return (
    <div role="listitem" className="nest" aria-level={depth + 1} hidden={hidden} data-collapsed={shut ? "" : undefined} style={{ "--depth": depth } as React.CSSProperties}>
      {/* Beside the row's link and not in it: a link holds no button. It lies over the row's left edge. */}
      {parent && (
        <button type="button" className="fold" aria-expanded={!shut} aria-label={`Rows under ${title}`} onClick={() => collapse(id, !shut)}>
          <span className="car" aria-hidden="true" />
        </button>
      )}
      {children}
    </div>
  );
}
