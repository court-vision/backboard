import Link from "next/link";

import { lineKey, PART_TITLE, readAsk } from "@/lib/asks";
import { prName, type Chain } from "@/lib/chain";
import { chainStatus } from "@/lib/chain-status";
import type { Entry, OnYou } from "@/lib/on-you";
import { sectionOpen, type SectionChoices } from "@/lib/prefs";
import { timeShown, type SortName } from "@/lib/sort";
import type { TreeRow } from "@/lib/store";
import type { JustTicked } from "@/lib/ticked";

import { AskLine, Bullet } from "./ask-line";
import { ChainLine } from "./chain-line";
import { Ago } from "./local-time";
import { Move } from "./move";

type Props = {
  list: OnYou;
  /** The line he just ticked off here, if he did. */
  ticked: JustTicked | null;
  choices: SectionChoices;
  /** The id of the open row, if any. */
  selected?: string;
  href: (id: string) => string;
  sort: SortName;
  now: number;
};

/**
 * What is on the owner across all rows, as one list in parts: what to press now, what to decide,
 * and what to try when he likes. The rows of a part are in the order he picked for the list. A
 * click on one opens the row, and a line can be ticked off right here.
 *
 * "Press now" is always shown, because an empty one says something too. Under it stand the merge
 * chains that will be his to start and are not yet, each with what it waits for.
 */
export function OnYouList({ list, ticked, choices, selected, href, sort, now }: Props) {
  const heading = (row: TreeRow, under: TreeRow | null) => <Heading row={row} under={under} open={row.id === selected} href={href(row.id)} sort={sort} now={now} />;
  return (
    <>
      {ticked && (
        <div className="undo" role="status">
          <p>
            <span className="mu">Ticked off:</span> {readAsk(ticked.line).words}
          </p>
          <Move row={ticked.row} move="untick" line={ticked.line} beside={selected ?? ""} label="Put back" about={`Put back: ${ticked.line}`} />
        </div>
      )}
      {list.parts
        .filter((part) => part.name === "press" || part.count > 0)
        .map((part) => (
          <details key={part.name} className="section" open={sectionOpen(part.name, choices, false)}>
            <summary className="sech" data-section={part.name}>
              <span className="car" aria-hidden="true" />
              {PART_TITLE[part.name]} <span className="n">{part.count}</span>
            </summary>
            {part.count === 0 && <p className="mu empty">{list.count === 0 ? "Nothing is on you." : "Nothing to press now."}</p>}
            <div role="list" aria-label={PART_TITLE[part.name]}>
              {part.entries.map((entry) => (
                <div role="listitem" key={entry.row.id} className={`ask${entry.row.id === selected ? " sel" : ""}`}>
                  {heading(entry.row, entry.under)}
                  <Lines entry={entry} beside={selected ?? ""} />
                </div>
              ))}
            </div>
            {part.name === "press" && list.notYet.length > 0 && (
              <>
                <p className="soon mu">Not yet: merge chains that cannot start, or should wait</p>
                <div role="list" aria-label="Merge chains that are not ready">
                  {list.notYet.map(({ row, under, chain }) => (
                    <div role="listitem" key={row.id} className={`ask later${row.id === selected ? " sel" : ""}`}>
                      {heading(row, under)}
                      <ChainLine chain={chain} now={now} />
                      {reasons(chain, now).map((reason, index) => (
                        <p key={index} className="mu sm">
                          {reason}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </details>
        ))}
    </>
  );
}

/** The row that asks. Its link covers everything around it that is not a button (see .ask in the stylesheet). */
function Heading({ row, under, open, href, sort, now }: { row: TreeRow; under: TreeRow | null; open: boolean; href: string; sort: SortName; now: number }) {
  const time = timeShown(row, sort);
  return (
    <div className="ask-h">
      {/* "page" and not "true": a row can be in more than one part, so the list is not scrolled to it (see Split). */}
      <Link prefetch={false} href={href} className="ask-t" aria-current={open ? "page" : undefined}>
        {row.title}
      </Link>
      {under && <span className="mu ask-u">in {under.title}</span>}
      <span className="mu ask-w">
        <Ago iso={time} now={now} what={time === row.createdAt ? "Made" : "Updated"} />
      </span>
    </div>
  );
}

function Lines({ entry: { row, chain, lines }, beside }: { entry: Entry; beside: string }) {
  return (
    <ul>
      {chain && (
        <li className="ask-l">
          <Bullet />
          <p>{startWords(chain)}</p>
        </li>
      )}
      {lines.map((line, index) => (
        <AskLine key={lineKey(lines, index)} row={row.id} line={line} beside={beside} />
      ))}
    </ul>
  );
}

/**
 * Why a chain is not his to start yet: what its waits say, and what blocks it. For checks that are
 * still at work the chain's own line says enough.
 */
function reasons(chain: Chain, now: number): string[] {
  const { state, why, waits } = chainStatus(chain, (step) => prName(step).split("/").at(-1)!, now);
  return [...waits.map((wait) => wait.why), ...(state === "blocked" ? why : [])];
}

/** What pressing Merge chain would merge. */
function startWords({ steps }: Chain): string {
  const left = steps.filter((step) => step.state !== "done");
  return left.length === 1 ? `Start the merge chain: ${left[0].title ?? "1 pull request"}` : `Start the merge chain: ${left.length} pull requests`;
}
