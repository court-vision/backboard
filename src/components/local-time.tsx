"use client";

import { useSyncExternalStore } from "react";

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
