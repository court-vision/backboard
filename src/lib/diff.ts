/** Past this many pairs of lines the middle of two texts is not compared, and shows as taken out and put in whole. */
const MOST = 4_000_000;

/** What changed from one text to another, line by line: "- " before a line that is gone, "+ " before one that is new. */
export function lineDiff(before: string, after: string): string[] {
  const [a, b] = [before.split("\n"), after.split("\n")];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const [gone, come] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  if (gone.length * come.length > MOST) return [...gone.map((line) => `- ${line}`), ...come.map((line) => `+ ${line}`)];

  // How many lines the rest of the two have in common, from each pair of places on.
  const common = Array.from({ length: gone.length + 1 }, () => new Uint32Array(come.length + 1));
  for (let i = gone.length - 1; i >= 0; i -= 1) {
    for (let j = come.length - 1; j >= 0; j -= 1) {
      common[i][j] = gone[i] === come[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const out: string[] = [];
  let [i, j] = [0, 0];
  while (i < gone.length || j < come.length) {
    if (i < gone.length && j < come.length && gone[i] === come[j]) {
      i += 1;
      j += 1;
    } else if (j === come.length || (i < gone.length && common[i + 1][j] >= common[i][j + 1])) {
      out.push(`- ${gone[i]}`);
      i += 1;
    } else {
      out.push(`+ ${come[j]}`);
      j += 1;
    }
  }
  return out;
}
