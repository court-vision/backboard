import { ViewFields } from "./searching";

type Props = {
  row: string;
  move: "done" | "undo";
  /** The version of the row that the page shows. The move is made on that one, or not at all. */
  seen: number;
  label: string;
  about?: string;
};

/** One of the owner's moves on a whole row, as a button. It posts to /api/row, which saves the row and draws the screen again. */
export function Move({ row, move, seen, label, about }: Props) {
  return (
    <form className="move" method="post" action="/api/row">
      <input type="hidden" name="row" value={row} />
      <input type="hidden" name="seen" value={seen} />
      <ViewFields />
      <button className="btn" type="submit" name="do" value={move} aria-label={about} title={about}>
        {label}
      </button>
    </form>
  );
}
