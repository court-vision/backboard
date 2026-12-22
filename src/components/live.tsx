"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** One move of a chain often writes twice (the step, then the line on the owner). This long after the last word, the screen draws once. */
const SETTLE_MS = 300;
/** How long to wait before each new try after the server turned the connection away. After the last one it is tried when he comes back to the tab. */
const TRY_AGAIN_MS = [3_000, 6_000, 12_000, 30_000, 60_000];

/**
 * Draws the screen again when a merge chain moves, wherever it is: the open row shows its steps and
 * the list says where each chain stands. A tab that is out of sight waits until it is looked at.
 */
export function Live() {
  const router = useRouter();
  useEffect(() => {
    let source: EventSource;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let missed = false;
    let cut = false;

    const draw = () => {
      if (document.hidden) {
        missed = true;
        return;
      }
      clearTimeout(settle);
      settle = setTimeout(() => router.refresh(), SETTLE_MS);
    };
    const connect = () => {
      clearTimeout(again);
      source = new EventSource("/api/live");
      source.addEventListener("chain", draw);
      source.addEventListener("open", () => {
        tries = 0;
        // What moved while the connection was cut was not heard.
        if (cut) draw();
        cut = false;
      });
      source.addEventListener("error", () => {
        cut = true;
        // A browser connects again by itself after a cut, but not when it gets an answer it cannot
        // use, such as the host's own error page in the middle of a deploy.
        if (source.readyState === EventSource.CLOSED && tries < TRY_AGAIN_MS.length) {
          again = setTimeout(connect, TRY_AGAIN_MS[tries]);
          tries += 1;
        }
      });
    };
    const seen = () => {
      if (document.hidden) return;
      if (source.readyState === EventSource.CLOSED) connect();
      if (!missed) return;
      missed = false;
      draw();
    };
    connect();
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearTimeout(settle);
      clearTimeout(again);
      source.close();
      document.removeEventListener("visibilitychange", seen);
    };
  }, [router]);
  return null;
}
