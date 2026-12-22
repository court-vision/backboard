import Link from "next/link";

import { excerpt, stretches, type Query, type Result, type Term } from "@/lib/search";

import { tone } from "./tone";

/** How many rows the screen lists for one search. */
const SHOWN = 30;
/** About how many characters of each place in a row are shown. */
const PASSAGE_CHARS = 180;

/** A text with the words of a search marked in it. With no search it is the text as it is. */
export function Marked({ text, terms }: { text: string; terms: Term[] }) {
  if (terms.length === 0) return text;
  return stretches(text, terms).map((stretch, index) => (stretch.hit ? <mark key={index}>{stretch.text}</mark> : stretch.text));
}

function heading(results: Result[], query: Query): string {
  if (results.length === 0) return `No row has “${query.text}”.`;
  if (results.every((result) => result.missing.length > 0)) return "No row has all of these words. The closest:";
  return results.length === 1 ? "1 row" : `${results.length} rows, best match first`;
}

type Props = {
  results: Result[];
  query: Query;
  selected?: string;
  /** The address of a row, opened at the place that answers the search when it has one. */
  href: (result: Result) => string;
};

/** What a search found, in place of the list: each row with the places in it that have the words. */
export function Results({ results, query, selected, href }: Props) {
  const { terms } = query;
  return (
    <section className="section" aria-label="Search results">
      <p className="sech plain" role="status">
        {heading(results, query)}
      </p>
      <div role="list" aria-label="Rows found">
        {results.slice(0, SHOWN).map((result) => {
          const { row, above, archived, passages, missing } = result;
          return (
            <div role="listitem" key={row.id}>
              <Link prefetch={false} href={href(result)} className={`row${row.id === selected ? " sel" : ""}`} aria-current={row.id === selected ? "true" : undefined}>
                <span className="row-t">
                  <Marked text={row.title} terms={terms} />
                  {above.length > 0 && <span className="under mu">In {above.map((other) => other.title).join(" › ")}</span>}
                </span>
                <span className="row-m">
                  <span className="row-s">
                    <span className={`chip ${archived ? "t-idle" : tone(row.status)}`}>{archived ? "Archived" : row.status}</span>
                  </span>
                </span>
                {row.onYou.length > 0 && (
                  <span className="oy" title="On you">
                    {row.onYou.length}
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
              </Link>
            </div>
          );
        })}
      </div>
      {results.length > SHOWN && <p className="mu empty">And {results.length - SHOWN} more rows. Add a word to narrow it.</p>}
    </section>
  );
}
