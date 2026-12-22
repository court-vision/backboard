"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** One move of a chain often writes twice (the step, then the line on the owner). This long after the last word, the screen draws once. */
const SETTLE_MS = 300;

/**
 * Draws the screen again when a merge chain moves, wherever it is: the open row shows its steps and
 * the list says where each chain stands. A tab that is out of sight waits until it is looked at.
 */
export function Live() {
  const router = useRouter();
  useEffect(() => {
    const source = new EventSource("/api/live");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let missed = false;
    let opened = false;

    const draw = () => {
      if (document.hidden) {
        missed = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => router.refresh(), SETTLE_MS);
    };
    const seen = () => {
      if (document.hidden || !missed) return;
      missed = false;
      draw();
    };
    source.addEventListener("chain", draw);
    source.addEventListener("open", () => {
      // The browser connects again by itself after a cut, such as a deploy. What moved meanwhile was not heard.
      if (opened) draw();
      opened = true;
    });
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearTimeout(timer);
      source.close();
      document.removeEventListener("visibilitychange", seen);
    };
  }, [router]);
  return null;
}
