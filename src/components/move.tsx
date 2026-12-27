import type { OwnerMove } from "@/lib/store";

import { ViewFields } from "./searching";

type Props = {
  row: string;
  move: OwnerMove["move"];
  /** The on_you line a tick or a put-back is about. */
  line?: string;
  seen?: string;
  label: string;
  about?: string;
  /**
   * For a button in the list of what is on him: the id of the row that is open beside it, or "" for
   * none. The press then leaves him where he is. A button on the open row leads back to that row.
   */
  beside?: string;
  /** Draw it as the empty box of a to-do list, with the label as its tooltip. */
  box?: boolean;
};

/** One of the owner's moves on a row, as a button. It posts to /api/row, which makes the move and draws the screen again. */
export function Move({ row, move, line, seen, label, about, beside, box = false }: Props) {
  return (
    <form className="move" method="post" action="/api/row">
      <input type="hidden" name="row" value={row} />
      {line !== undefined && <input type="hidden" name="line" value={line} />}
      {seen !== undefined && <input type="hidden" name="seen" value={seen} />}
      {beside !== undefined && <input type="hidden" name="beside" value={beside} />}
      <ViewFields />
      <button className={box ? "tickbox" : "btn"} type="submit" name="do" value={move} aria-label={about} title={box ? label : undefined}>
        {box ? null : label}
      </button>
    </form>
  );
}
