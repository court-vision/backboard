"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";

import { SORT_COOKIE } from "@/lib/prefs";
import { SORTS, type SortName } from "@/lib/sort";

import { listToTop, writeCookie } from "./split";

/**
 * The order the rows are in. The server sorts them, from the cookie this writes, so the next page
 * and the next visit draw the list the same way.
 */
export function SortPicker({ sort }: { sort: SortName }) {
  const router = useRouter();
  const [, start] = useTransition();
  const [picked, pick] = useOptimistic(sort);
  return (
    <label className={`sort${picked === "placed" ? "" : " on"}`} title="The order the rows are in">
      <span className="vh">Sort the rows by</span>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path d="M4.5 13V3M2 5.5 4.5 3 7 5.5M11.5 3v10M9 10.5l2.5 2.5 2.5-2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <select
        value={picked}
        onChange={(event) => {
          const next = event.target.value as SortName;
          writeCookie(SORT_COOKIE, next);
          listToTop();
          start(() => {
            pick(next);
            router.refresh();
          });
        }}
      >
        {SORTS.map(({ name, label }) => (
          <option key={name} value={name}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
