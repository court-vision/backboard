"use client";

import { MAX_QUERY } from "@/lib/view";

import { useSearching } from "./searching";

/**
 * The search field over the list. Every key searches (see ./searching). Without this script the
 * field is a form that asks the server on Enter.
 */
export function SearchBox() {
  const { view, typed, type, settle } = useSearching();
  return (
    <form
      className="find-f"
      role="search"
      method="get"
      onSubmit={(event) => {
        event.preventDefault();
        settle();
        // On a phone the keyboard covers the results. Leaving the field puts it away.
        if (window.matchMedia("(pointer: coarse)").matches) event.currentTarget.querySelector("input")?.blur();
      }}
    >
      {view.list !== "all" && <input type="hidden" name="on" value={view.list} />}
      <svg className="find-i" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
        <path d="M7 12.2A5.2 5.2 0 1 0 7 1.8a5.2 5.2 0 0 0 0 10.4ZM10.8 10.8l3.6 3.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        name="q"
        value={typed}
        maxLength={MAX_QUERY}
        placeholder="Search rows and docs"
        aria-label="Search rows and docs"
        aria-controls="list-pane"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(event) => type(event.target.value)}
      />
    </form>
  );
}
