"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { catchUp } from "@/lib/text-copy";

/** One move of a chain often writes twice (the step, then the line on the owner). This long after the last word, the screen draws once. */
const SETTLE_MS = 300;
/** How long to wait before each new try after the server turned the connection away. After the last one it is tried when he comes back to the tab. */
const TRY_AGAIN_MS = [3_000, 6_000, 12_000, 30_000, 60_000];

/**
 * Draws the screen again when a merge chain moves, wherever it is: the open row shows its steps and
 * the list says where each chain stands. A tab that is out of sight waits until it is looked at.
 *
 * It also keeps this tab's copy of the text (lib/text-copy) as new as the rows are.
 *
 * `mark` is where the telling stood when the server drew this page (lib/live). Each connection says
 * the mark it starts from, so what moved before the first one or during a cut is not missed.
 */
export function Live({ mark }: { mark: string }) {
  const router = useRouter();
  const drawn = useRef(mark);
  useEffect(() => {
    drawn.current = mark;
  }, [mark]);
  useEffect(() => {
    let source: EventSource;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    let missed = false;
    let text: string | null = null;

    const draw = () => {
      if (document.hidden) {
        missed = true;
        return;
      }
      clearTimeout(settle);
      settle = setTimeout(() => router.refresh(), SETTLE_MS);
    };
    const read = () => {
      if (text !== null && !document.hidden) void catchUp(text);
    };
    const connect = () => {
      clearTimeout(again);
      source = new EventSource("/api/live");
      source.addEventListener("chain", draw);
      source.addEventListener("mark", (event) => {
        tries = 0;
        if (event.data !== drawn.current) draw();
      });
      source.addEventListener("text", (event) => {
        text = event.data;
        read();
      });
      source.addEventListener("error", () => {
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
      read();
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
