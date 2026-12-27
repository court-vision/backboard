"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { lookAgain } from "@/lib/text-copy";

// A timer set for longer than this, about 25 days, goes off at once.
const LONGEST_MS = 2 ** 31 - 1;

/**
 * Draws the screen again once, `ms` after the server drew it: when a time that a merge chain waits
 * for has come, or a chain that is done has had its day in the graph of them all. The server counts how long that is, so a browser whose clock is off is not early.
 * A tab that is out of sight is drawn when it is looked at, and so is one whose machine slept.
 * The search has its own copy of what is on him, which is brought up to date too.
 */
export function Wake({ drawn, ms }: { drawn: number; ms: number }) {
  const router = useRouter();
  useEffect(() => {
    const due = Date.now() + ms;
    const look = () => {
      if (document.hidden || Date.now() < due) return;
      router.refresh();
      void lookAgain();
    };
    let timer: ReturnType<typeof setTimeout>;
    const sleep = () => {
      // Looked at again when it goes off, because it may be one of several, and the clock may have been set back meanwhile.
      const left = Math.max(0, due - Date.now());
      timer = setTimeout(() => (Date.now() < due ? sleep() : look()), Math.min(left + 200, LONGEST_MS));
    };
    sleep();
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
    // Each drawing starts the count anew, from its own `drawn`.
  }, [router, drawn, ms]);
  return null;
}
