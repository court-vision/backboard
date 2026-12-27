import { CHAIN_ON_YOU_PREFIX, readAsk } from "@/lib/asks";

import { Move } from "./move";

type Props = {
  row: string;
  /** One line of the row's on_you, as it is stored. */
  line: string;
  /** For the list of what is on him: the id of the row that is open beside it, or "" for none (see Move). */
  beside?: string;
  /** The line is only shown: nothing can be done with it. */
  still?: boolean;
  /** An id for the line on the page, where a search leads to it. */
  id?: string;
};

const KIND = { press: "Press", decide: "Decide", try: "Try" };

/**
 * A line that is on the owner, with what he can do about it: tick it off. The open row and the list
 * of what is on him both draw their lines with this. In the open row the line has the word for what
 * it asks and a button. In the list it is an item of a to-do list, under the heading of its part.
 */
export function AskLine({ row, line, beside, still = false, id }: Props) {
  const { kind, words } = readAsk(line);
  // The merge chain's own lines follow the chain, so they are not his to tick.
  const chains = line.startsWith(CHAIN_ON_YOU_PREFIX);
  const tick = !still && !chains;

  if (beside !== undefined) {
    return (
      <li className="ask-l" id={id}>
        {tick ? <Move row={row} move="tick" line={line} beside={beside} label="Tick off" about={`Tick off: ${words}`} box /> : <Bullet />}
        <p>{words}</p>
      </li>
    );
  }
  return (
    <li className="line" id={id}>
      <p className="grow">
        {kind !== null && !chains && (
          <>
            <b className="kind">{KIND[kind]}</b>{" "}
          </>
        )}
        <span data-words>{words}</span>
      </p>
      {tick && <Move row={row} move="tick" line={line} label="Tick off" about={`Tick off: ${line}`} />}
    </li>
  );
}

/** Stands where the box is, before a line of the list that is not ticked off. */
export function Bullet() {
  return (
    <span className="ask-m" aria-hidden="true">
      •
    </span>
  );
}
