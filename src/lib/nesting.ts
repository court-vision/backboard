/**
 * The lines that tie the rows under a row to it, one mark for each step of
 * depth, from the outside in. The last mark is the row's own: a branch, or the
 * end of the line when no more rows sit beside it further down. The ones
 * before it are the lines of the rows above it that go on past it.
 */
export type Tie = "branch" | "end" | "past" | "none";

/** `rows` as they are shown, every parent followed by the rows under it. */
export function ties(rows: { depth: number }[]): Tie[][] {
  const out: Tie[][] = [];
  // Read from the bottom up: whether a row further down still hangs from the line at each depth.
  const more: boolean[] = [];
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const { depth } = rows[at];
    out[at] = Array.from({ length: depth }, (_, index) => {
      const level = index + 1;
      if (level === depth) return more[level] ? "branch" : "end";
      return more[level] ? "past" : "none";
    });
    more.length = depth;
    more[depth] = true;
  }
  return out;
}

/** The rows above a row, the top one first, and every row under it at any depth. */
export type Kin<Row> = { above: Row[]; under: Row[] };

/** Each row's kin. `rows` as they are shown, every parent followed by the rows under it. */
export function kin<Row extends { depth: number }>(rows: Row[]): Kin<Row>[] {
  const path: { row: Row; under: Row[] }[] = [];
  return rows.map((row) => {
    path.length = Math.min(path.length, row.depth);
    for (const above of path) above.under.push(row);
    const own = { row, under: [] as Row[] };
    const above = path.map((one) => one.row);
    path.push(own);
    return { above, under: own.under };
  });
}
