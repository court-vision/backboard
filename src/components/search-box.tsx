"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

import { MAX_QUERY, viewQuery } from "@/lib/view";

/** How long he has to stop typing before the search is made, in milliseconds. */
const PAUSE = 200;

type Props = {
  /** The search the page was drawn for. */
  q: string;
  /** The page he is on, which stays open while he searches. */
  path: string;
  onlyMine: boolean;
};

/**
 * The search field over the list. It searches as he types: the words go into the page's address,
 * and the server draws the list again as what it found. So a search can be reloaded, and it is
 * still there after a row is opened from it. Without this script the field is a form that does the
 * same on Enter.
 */
export function SearchBox({ q, path, onlyMine }: Props) {
  const router = useRouter();
  const [asking, ask] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  /** The search last sent, or last shown to him. */
  const sent = useRef(q);
  const timer = useRef<number | undefined>(undefined);

  // The search changed and not from this field (a link that ends it, the Back button), so the field follows.
  // While a search he typed is on its way, the page may still show the one before it: that is no such change.
  useEffect(() => {
    if (asking || q === sent.current || !input.current) return;
    sent.current = q;
    input.current.value = q;
  }, [q, asking]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function search(text: string) {
    window.clearTimeout(timer.current);
    const next = text.trim();
    if (next === sent.current) return;
    sent.current = next;
    ask(() => router.replace(`${path}${viewQuery({ onlyMine, q: next })}`, { scroll: false }));
  }

  return (
    <form
      className="find-f"
      role="search"
      method="get"
      action={path}
      onSubmit={(event) => {
        event.preventDefault();
        if (!input.current) return;
        search(input.current.value);
        // On a phone the keyboard covers the results. Leaving the field puts it away.
        if (window.matchMedia("(pointer: coarse)").matches) input.current.blur();
      }}
    >
      {onlyMine && <input type="hidden" name="on" value="you" />}
      <svg className="find-i" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <path d="M7 12.2A5.2 5.2 0 1 0 7 1.8a5.2 5.2 0 0 0 0 10.4ZM10.8 10.8l3.6 3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <input
        ref={input}
        type="search"
        name="q"
        defaultValue={q}
        maxLength={MAX_QUERY}
        placeholder="Search rows and docs"
        aria-label="Search rows and docs"
        aria-controls="list-pane"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(event) => {
          const text = event.target.value;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => search(text), PAUSE);
        }}
      />
    </form>
  );
}
