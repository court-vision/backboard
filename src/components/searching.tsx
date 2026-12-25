"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition } from "react";

import { parseQuery, type Query, type SearchIndex } from "@/lib/search";
import { currentIndex, watchIndex } from "@/lib/text-copy";
import { viewFrom, viewParams, type View } from "@/lib/view";

/** How long he has to stop typing before the search goes into the page's address, in milliseconds. */
const PAUSE_MS = 250;

type Searching = {
  /** What the list shows now: his view, with the search as it is in the field. */
  view: View;
  /** What is in the field, to the letter. */
  typed: string;
  /** The search in the field, taken apart. Null when there is none. */
  query: Query | null;
  /** This tab's index of the text. Null until its copy is here, and then the server searches. */
  index: SearchIndex | null;
  type: (text: string) => void;
  /** Puts what he typed into the address now. */
  settle: () => void;
  /** Ends the search. */
  end: () => void;
};

const Context = createContext<Searching | null>(null);

export function useSearching(): Searching {
  const searching = useContext(Context);
  if (!searching) throw new Error("This belongs inside the screen's frame.");
  return searching;
}

const searchIn = (params: URLSearchParams) => viewFrom((name) => params.get(name)).q;

/**
 * The frame of the screen, which holds the search. Each key is answered here, in the page, from the
 * tab's copy of the text (lib/text-copy). Once he pauses, the search goes into the page's address, so
 * it can be reloaded and is still there after a row is opened from it.
 */
export function Frame({ onlyMine, className, children }: { onlyMine: boolean; className: string; children: React.ReactNode }) {
  const router = useRouter();
  const [, ask] = useTransition();
  const params = useSearchParams();
  // `ahead` says that he typed it, so that the address does not have it yet.
  const [{ typed, ahead }, set] = useState(() => ({ typed: searchIn(params), ahead: false }));
  const index = useSyncExternalStore(watchIndex, currentIndex, () => null);
  const pause = useRef<number | undefined>(undefined);

  const searching = useMemo(
    (): Searching => ({
      view: { onlyMine, q: typed.trim() },
      typed,
      query: parseQuery(typed),
      index,
      type: (text) => set({ typed: text, ahead: true }),
      settle() {
        window.clearTimeout(pause.current);
        if (!ahead) return;
        const url = new URL(window.location.href);
        const q = typed.trim();
        if (q === searchIn(url.searchParams)) return;
        if (q) url.searchParams.set("q", q);
        else url.searchParams.delete("q");
        // The place it names in the open row is where another search landed.
        url.hash = "";
        // The page has shown this search already. Without the copy, the server has to.
        if (index) window.history.replaceState(null, "", url);
        else ask(() => router.replace(`${url.pathname}${url.search}`, { scroll: false }));
      },
      // The link that ends it leads to an address without it.
      end: () => set({ typed: "", ahead: false }),
    }),
    [onlyMine, typed, ahead, index, router],
  );

  const { settle } = searching;
  useEffect(() => {
    pause.current = window.setTimeout(settle, PAUSE_MS);
    return () => window.clearTimeout(pause.current);
  }, [settle]);

  // The Back button may lead to the same row with another search.
  useEffect(() => {
    const back = () => set({ typed: searchIn(new URLSearchParams(window.location.search)), ahead: false });
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  return (
    <Context value={searching}>
      {/* A click may lead away. The search is in the address by then, so the Back button comes back to it. */}
      <div className={className} onClickCapture={settle}>
        {children}
      </div>
    </Context>
  );
}

type ViewLinkProps = Omit<React.ComponentProps<typeof Link>, "href"> & {
  path: string;
  /** An earlier version of the row's doc. */
  version?: number;
  /** The id of the place in the page to land on. */
  place?: string;
};

/** A link to a row, or to the list alone, that keeps his view and his search. */
export function ViewLink({ path, version, place, ...rest }: ViewLinkProps) {
  const params = viewParams(useSearching().view);
  if (version !== undefined) params.set("v", String(version));
  return <Link prefetch={false} href={`${path}${params.size ? `?${params}` : ""}${place ? `#${place}` : ""}`} {...rest} />;
}

/** A link that ends the search. The list is back at once, before the page it leads to is. */
export function EndLink(props: React.ComponentProps<typeof Link>) {
  return <Link prefetch={false} onNavigate={useSearching().end} {...props} />;
}

/** The two views of the list. While he searches neither is on, and a click on one ends the search. */
export function Views({ path, onYou }: { path: string; onYou: number }) {
  const { view, query } = useSearching();
  const on = query ? null : view.onlyMine ? "mine" : "all";
  return (
    <nav className="seg" aria-label="Which rows">
      <EndLink href={path} className={`segb${on === "all" ? " on" : ""}`} aria-current={on === "all" ? "page" : undefined}>
        All rows
      </EndLink>
      <EndLink href={`${path}?on=you`} className={`segb${on === "mine" ? " on" : ""}`} aria-current={on === "mine" ? "page" : undefined} title="Everything on you, across all rows">
        On you
        {onYou > 0 && <span className="oy">{onYou}</span>}
      </EndLink>
    </nav>
  );
}

/** The view and the search as fields of a form, so the page a button leads back to has the list as it was. */
export function ViewFields() {
  const { onlyMine, q } = useSearching().view;
  return (
    <>
      {onlyMine && <input type="hidden" name="on" value="you" />}
      {q && <input type="hidden" name="q" value={q} />}
    </>
  );
}
