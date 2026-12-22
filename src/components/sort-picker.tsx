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
    <label className="sort" title="The order the rows are in">
      <span className="vh">Sort the rows by</span>
      <select
        value={picked}
        className={picked === "placed" ? undefined : "on"}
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
