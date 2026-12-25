import { Fragment } from "react";

import { conditionWords, stillFor, type Wait } from "@/lib/waits";

import { LocalTime } from "./local-time";

/** What a wait is still for, reading on from "Wait until". A time is in the viewer's own zone. */
export function Until({ wait, now }: { wait: Wait; now: number }) {
  return stillFor(wait, now).map(({ kind }, index) => (
    <Fragment key={kind}>
      {index > 0 && ", and "}
      {kind === "from" ? <LocalTime iso={wait.from!} /> : conditionWords(wait, kind)}
    </Fragment>
  ));
}
