import { Fragment } from "react";

import { prName, type Chain } from "@/lib/chain";
import { chainStatus } from "@/lib/chain-status";

import { MiniGraph } from "./chain-graph";
import { Until } from "./until";

/** Where a row's merge chain stands, under the row. A chain that is done is behind the row and says nothing here. */
export function ChainLine({ chain, now }: { chain: Chain; now: number }) {
  const { state, label, why, waits, done, total } = chainStatus(chain, prName, now);
  if (state === "done") return null;
  return (
    <span className={`rowc s-${state}`} title={[...waits.map((wait) => wait.why), ...why].join("\n") || undefined}>
      <MiniGraph chain={chain} now={now} />
      <span>
        <span className="mu">Merge chain:</span> {state !== "wait" && <b>{label}</b>}
        {waits.map((wait, index) => (
          <Fragment key={wait.key}>
            {(index > 0 || state !== "wait") && ", "}
            <b className="till">
              {index === 0 && state === "wait" ? "Wait" : "wait"} until <Until wait={wait} now={now} />
            </b>
          </Fragment>
        ))}{" "}
        <span className="mu">· {done} of {total} done</span>
      </span>
    </span>
  );
}
