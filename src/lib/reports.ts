import type { Db } from "./db";
import { diagramReport } from "./diagrams";
import { imageReport } from "./images";

/** What a thread is told of a text it just saved: how its diagrams and images came out. It is saved by then, so what fails here is only logged. */
export async function shownReports(db: Db, body: string): Promise<string[]> {
  const lines: string[] = [];
  for (const report of [() => diagramReport(body), () => imageReport(db, body)]) {
    try {
      const said = await report();
      if (said) lines.push(said);
    } catch (error) {
      console.error("backboard connector: a report on a saved doc failed", error);
    }
  }
  return lines;
}
