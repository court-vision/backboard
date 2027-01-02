"use client";

import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { countFound, excerpt, parseQuery, stretches, type Query, type Result, type Term } from "@/lib/search";
import { FOUND_ID, resultPath } from "@/lib/view";

import { SearchBox } from "./search-box";
import { useSearching, ViewLink } from "./searching";
import { listToTop } from "./split";
import { tone } from "./tone";

/** How many rows the screen lists for one search. */
const SHOWN = 30;
/** About how many characters of each place in a row are shown. */
const PASSAGE_CHARS = 180;

/** A text with the words of a search marked in it. */
function Marked({ text, terms }: { text: string; terms: Term[] }) {
  return stretches(text, terms).map((stretch, index) => (stretch.hit ? <mark key={index}>{stretch.text}</mark> : stretch.text));
}

function heading(results: Result[], query: Query): string {
  if (results.length === 0) return `No row or doc has “${query.text}”.`;
  if (results.every((result) => result.missing.length > 0)) return "Nothing has all of these words. The closest:";
  return `${countFound(results)}${results.length === 1 ? "" : ", best match first"}`;
}

/** What a search found: each row or doc with the places in it that have the words. `selected` is where the open one is. */
function Results({ results, query, selected }: { results: Result[]; query: Query; selected?: string }) {
  const { terms } = query;
  return (
    <section className="section" aria-label="Search results">
      <p className="sech plain" role="status">
        {heading(results, query)}
      </p>
      <div role="list" aria-label="Rows and docs found">
        {results.slice(0, SHOWN).map((result) => {
          const { row, above, archived, passages, missing } = result;
          const path = resultPath(result);
          return (
            <div role="listitem" key={path}>
              {/* The row opens at the place that answers the search, when it has one. */}
              <ViewLink
                path={path}
                place={passages.length > 0 ? FOUND_ID : undefined}
                className={`row${result.doc ? " of-doc" : ""}${path === selected ? " sel" : ""}`}
                aria-current={path === selected ? "true" : undefined}
              >
                <span className="row-t">
                  <Marked text={row.title} terms={terms} />
                  {above.length > 0 && <span className="under mu">In {above.map((other) => other.title).join(" › ")}</span>}
                </span>
                <span className="row-m">
                  <span className="row-s">
                    <span className={`chip ${archived ? "t-idle" : tone(row.status)}`}>{archived ? "Archived" : row.status}</span>
                  </span>
                </span>
                {row.onYou > 0 && (
                  <span className="oy" title="On you">
                    {row.onYou}
                    <span className="vh"> on you</span>
                  </span>
                )}
                {(passages.length > 0 || missing.length > 0) && (
                  <span className="hits">
                    {passages.map((passage, index) => (
                      <span key={index} className="hit">
                        <span className="hit-l">
                          <Marked text={passage.label} terms={terms} />
                        </span>{" "}
                        <Marked text={excerpt(passage.text, terms, PASSAGE_CHARS)} terms={terms} />
                      </span>
                    ))}
                    {missing.length > 0 && <span className="hit mu">Does not have: {missing.join(", ")}</span>}
                  </span>
                )}
              </ViewLink>
            </div>
          );
        })}
      </div>
      {results.length > SHOWN && <p className="mu empty">And {results.length - SHOWN} more. Add a word to narrow it.</p>}
    </section>
  );
}

type ListProps = {
  /** The search the server drew this page for, and what it found. */
  drawn: { q: string; results: Result[] };
  /** Where the open row or doc is. */
  selected?: string;
  /** What picks the order of the list. */
  order: React.ReactNode;
  /** The list. */
  children: React.ReactNode;
};

/**
 * The left side of the screen: the search field over the list. While he searches, what the search
 * found is in the list's place. The list stays in the page, so it is back at once when he empties
 * the field.
 */
export function Finder({ drawn, selected, order, children }: ListProps) {
  const { query: typed, index } = useSearching();
  // Until this tab has its copy of the text, the server searches, and what it found last stays until it has answered.
  const query = useMemo(() => (index ? typed : parseQuery(drawn.q)), [index, typed, drawn.q]);
  const results = useMemo(() => (index && query ? index.search(query) : drawn.results), [index, query, drawn.results]);

  // Another search is another list, so it starts at its top. The first one drawn keeps where he was:
  // he may have just opened a row from it.
  const text = query?.text ?? "";
  const shown = useRef(text);
  useLayoutEffect(() => {
    if (shown.current === text) return;
    shown.current = text;
    listToTop();
  }, [text]);

  return (
    <>
      <div className="find">
        <SearchBox />
        {/* What a search found is in its own order, the best match first. */}
        {!query && order}
      </div>
      {query && <Results results={results} query={query} selected={selected} />}
      <div hidden={query !== null}>{children}</div>
    </>
  );
}

/** The name of the marks in the open row, as the stylesheet knows them. */
const MARKS = "found";

/**
 * Marks the words of the search in the open row, in everything inside a `data-words`. The marks are
 * laid over the text and change nothing in it (the browser's Custom Highlight API), so they follow
 * each key without the server drawing the row again. `drawn` is when it last did.
 */
export function RowMarks({ drawn }: { drawn: number }) {
  // The marks may come a moment after the results, so that a long doc does not hold those up.
  const query = useDeferredValue(useSearching().query);
  useEffect(() => {
    if (!query || !("highlights" in CSS)) return;
    const marks = new Highlight();
    for (const words of document.querySelectorAll("[data-words]")) {
      const texts = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node; node = texts.nextNode()) {
        let at = 0;
        for (const { text, hit } of stretches(node.nodeValue ?? "", query.terms)) {
          if (hit) marks.add(new StaticRange({ startContainer: node, startOffset: at, endContainer: node, endOffset: at + text.length }));
          at += text.length;
        }
      }
    }
    CSS.highlights.set(MARKS, marks);
    return () => {
      CSS.highlights.delete(MARKS);
    };
  }, [query, drawn]);
  return null;
}
