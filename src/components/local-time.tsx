"use client";

import { useSyncExternalStore } from "react";

import { ago } from "@/lib/ago";

const SHAPE: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

const never = () => () => undefined;

/** A time in the viewer's own zone. The server cannot know the zone, so it writes UTC until the page is live. */
export function LocalTime({ iso }: { iso: string }) {
  const text = useSyncExternalStore(
    never,
    () => new Intl.DateTimeFormat(undefined, SHAPE).format(new Date(iso)),
    () => new Intl.DateTimeFormat("en-US", { ...SHAPE, timeZone: "UTC" }).format(new Date(iso)),
  );
  return <time dateTime={iso}>{text}</time>;
}

function everyMinute(tell: () => void): () => void {
  const timer = setInterval(tell, 60_000);
  return () => clearInterval(timer);
}

/**
 * How long ago a time was ("3h"), kept true while the page is open, with the time itself on hover.
 * `now` is the server's clock when it drew the page. `sentence` writes it for the end of one: "3h ago".
 */
export function Ago({ iso, now, what, sentence = false }: { iso: string; now: number; what?: string; sentence?: boolean }) {
  const text = useSyncExternalStore(
    everyMinute,
    () => ago(iso, Date.now()),
    () => ago(iso, now),
  );
  const full = useSyncExternalStore(
    never,
    () => new Intl.DateTimeFormat(undefined, SHAPE).format(new Date(iso)),
    () => undefined,
  );
  return (
    <time dateTime={iso} title={full && (what ? `${what} ${full}` : full)}>
      {!sentence ? text : text === "now" ? "just now" : `${text} ago`}
    </time>
  );
}
