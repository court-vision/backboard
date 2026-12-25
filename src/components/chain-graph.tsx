import { inOrder, type Chain, type Step } from "@/lib/chain";
import { stepLook, type StepLook } from "@/lib/chain-status";
import { layoutGraph } from "@/lib/graph";
import { everyStep, isWait, waitState, type Wait, type WaitState } from "@/lib/waits";

import { Glyph, type Mark } from "./glyph";
import { StepLink } from "./step-link";
import { Until } from "./until";

/**
 * A merge chain drawn as a directed graph, left to right. Each step is a bar that fills as its pull
 * request is merged and then deployed, and a line leads from it to each step that waits for it. A
 * chain where every step waits for the one before it is one row of bars: a progress bar. A wait
 * (lib/waits) has no bar, since nothing of it gets done: it is a stretch of the line, dashed for as
 * long as it tells the owner to hold off.
 *
 * lib/graph says where everything goes. Lanes and gaps have a fixed size, which the stylesheet
 * shares (.graph), and the columns share whatever width there is.
 */

/** The id of a step's place in the list of steps, which its bar in the graph leads to. */
export const stepId = (key: string) => `step-${key}`;

/** The height of a lane, the middle of the bar in it, and the width of the gap between two columns, in pixels. */
const LANE = 62;
const MIDDLE = 5;
const GAP = 24;
/** The least width of a column, in pixels: enough for a pull request's name, or for the time in a wait. */
const COLUMN = 92;
const WAIT_COLUMN = 140;

const MARK: Record<StepLook["look"], Mark> = { idle: "empty", checking: "running", ready: "ready", live: "running", done: "yes", bad: "no" };

/** The steps and the waits of a chain by key, and how they are laid out. */
function drawing(chain: Chain) {
  const steps = inOrder(everyStep(chain));
  return {
    byKey: new Map(steps.map((step) => [step.key, step])),
    graph: layoutGraph(steps.map((step) => ({ key: step.key, after: isWait(step) ? step.after : [...step.after, ...step.waits] }))),
  };
}

const WAIT_WORD: Record<WaitState, string> = { standing: "Wait until", over: "The wait is over", skipped: "Went ahead" };
const WAIT_MARK: Record<WaitState, Mark> = { standing: "clock", over: "yes", skipped: "skipped" };

export function ChainGraph({ chain, name, now }: { chain: Chain; name: (step: Step) => string; now: number }) {
  const { byKey, graph } = drawing(chain);
  const height = graph.lanes * LANE;
  // The way on from a step is open once the step is done. From a wait it is once the way to it is, and it no longer stands.
  const isOpen = (step: Step | Wait): boolean =>
    isWait(step) ? waitState(step, chain, now) !== "standing" && step.after.every((key) => isOpen(byKey.get(key)!)) : step.state === "done";
  const open = (key: string) => (isOpen(byKey.get(key)!) ? " open" : "");
  const waitColumns = new Set(graph.nodes.filter((node) => isWait(byKey.get(node.key)!)).map((node) => node.column));
  const gaps = Array.from({ length: Math.max(0, graph.columns - 1) }, (_, column) => column);

  return (
    <div className="graph-room">
      <div
        className="graph"
        role="group"
        aria-label="The steps, in the order they merge"
        style={{
          gridTemplateColumns: Array.from({ length: graph.columns }, (_, column) => `minmax(${waitColumns.has(column) ? WAIT_COLUMN : COLUMN}px, 1fr)`).join(` ${GAP}px `),
          gridTemplateRows: `repeat(${graph.lanes}, ${LANE}px)`,
        }}
      >
        {gaps.map((column) => (
          <svg key={column} className="gl" style={{ gridColumn: 2 * column + 2, gridRow: "1 / -1" }} width={GAP} height={height} viewBox={`0 0 ${GAP} ${height}`} aria-hidden="true">
            {graph.links
              .filter((link) => link.column === column)
              // A line that is open is drawn over one that is not, where the two share a stretch.
              .sort((a, b) => open(a.from).length - open(b.from).length)
              .map((link) => {
                const from = link.fromLane * LANE + MIDDLE;
                const to = link.toLane * LANE + MIDDLE;
                return <path key={`${link.from}-${link.toLane}`} className={`way${open(link.from)}`} d={from === to ? `M0 ${from}H${GAP}` : `M0 ${from}C${GAP * 0.6} ${from} ${GAP * 0.4} ${to} ${GAP} ${to}`} />;
              })}
          </svg>
        ))}
        {graph.passes.map((pass) => (
          <span key={`${pass.from}-${pass.column}`} className={`gp${open(pass.from)}`} style={{ gridColumn: 2 * pass.column + 1, gridRow: pass.lane + 1 }} />
        ))}
        {graph.nodes.map((node) => {
          const step = byKey.get(node.key)!;
          const place = { gridColumn: 2 * node.column + 1, gridRow: node.lane + 1 };
          if (isWait(step)) {
            const state = waitState(step, chain, now);
            return (
              <div key={node.key} className="gn-at" style={place}>
                <StepLink to={stepId(node.key)} className={`gn w-${state}${open(node.key)}`} title={step.why}>
                  <span className="gn-wait" />
                  <span className="gn-n">{WAIT_WORD[state]}</span>
                  <span className="gn-w">
                    <Glyph mark={WAIT_MARK[state]} />
                    <span className="gn-u">
                      <Until wait={step} now={now} />
                    </span>
                  </span>
                </StepLink>
              </div>
            );
          }
          const { look, word, filled } = stepLook(step);
          return (
            <div key={node.key} className="gn-at" style={place}>
              <StepLink to={stepId(node.key)} className={`gn k-${look}`} title={step.title ?? undefined}>
                <span className="gn-bar">
                  <span className="gn-fill" style={{ width: `${filled * 100}%` }} />
                </span>
                <span className="gn-n">{name(step)}</span>
                <span className="gn-w">
                  <Glyph mark={MARK[look]} />
                  {word}
                </span>
              </StepLink>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The sizes of the small drawing, in pixels. */
const MINI = { width: 72, bar: 6, lane: 9, gap: 5 };

/** The same drawing at the size of a word, for a row in the list. */
export function MiniGraph({ chain, now }: { chain: Chain; now: number }) {
  const { byKey, graph } = drawing(chain);
  const gap = graph.columns > 8 ? 2 : MINI.gap;
  const wide = (MINI.width - gap * (graph.columns - 1)) / graph.columns;
  const x = (column: number) => column * (wide + gap);
  const y = (lane: number) => lane * MINI.lane;
  const middle = (lane: number) => y(lane) + MINI.bar / 2;
  const height = (graph.lanes - 1) * MINI.lane + MINI.bar;
  return (
    <svg className="mini" width={MINI.width} height={height} viewBox={`0 0 ${MINI.width} ${height}`} aria-hidden="true">
      {graph.links.map((link) => (
        <path key={`${link.from}-${link.column}-${link.toLane}`} className="way" d={`M${x(link.column) + wide} ${middle(link.fromLane)}L${x(link.column + 1)} ${middle(link.toLane)}`} />
      ))}
      {graph.passes.map((pass) => (
        <path key={`${pass.from}-${pass.column}`} className="way" d={`M${x(pass.column)} ${middle(pass.lane)}h${wide}`} />
      ))}
      {graph.nodes.map((node) => {
        const step = byKey.get(node.key)!;
        if (isWait(step)) {
          return <path key={node.key} className={`way w-${waitState(step, chain, now)}`} d={`M${x(node.column)} ${middle(node.lane)}h${wide}`} />;
        }
        const { look, filled } = stepLook(step);
        const at = { x: x(node.column), y: y(node.lane), height: MINI.bar, rx: Math.min(3, wide / 2) };
        return (
          <g key={node.key} className={`k-${look}`}>
            {look === "ready" ? (
              // Only an outline, drawn inside the bar's own size: a full bar would read as one that is behind it.
              <rect className="bar" x={at.x + 0.5} y={at.y + 0.5} width={wide - 1} height={at.height - 1} rx={Math.max(0, at.rx - 0.5)} />
            ) : (
              <rect className="bar" {...at} width={wide} />
            )}
            {filled > 0 && <rect className="fill" {...at} width={wide * filled} />}
          </g>
        );
      })}
    </svg>
  );
}
