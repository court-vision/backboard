import { namer, prName, type Chain, type Namer } from "@/lib/chain";
import { together, type ChainMap, type Family, type LineState, type MapNode, type RailLine } from "@/lib/chain-map";
import { chainStatus, stepLook } from "@/lib/chain-status";
import { chainGraph, downGraph, type Stroke } from "@/lib/graph";
import { chainAsks } from "@/lib/on-you";
import { everyStep, isWait, openWays, waitState } from "@/lib/waits";

import { CHAIN_TONE } from "./chain";
import { ChainButtons } from "./chain-buttons";
import { MARK, stepId, WAIT_MARK } from "./chain-graph";
import { Glyph } from "./glyph";
import { ViewLink } from "./searching";
import { tone } from "./tone";
import { Until } from "./until";

/**
 * Every merge chain as one graph (lib/chain-map): a box for each chain, with its steps in it from
 * top to bottom, and a line to it from each chain it waits for. A click on a box opens its row, and
 * each chain that is his to start has its own button.
 *
 * The page holds both ways to draw the lines, and the stylesheet shows one (.fam): with room for it
 * the chains stand from left to right, and otherwise under each other with the lines beside them. A
 * box stands on three rows of the grid: its head, where lines arrive, its body, and its foot, where
 * a line beside it leaves. That is what lets a line find a box whatever the height of its text.
 */

/** The rows of the grid for each box: head, body, foot, and the gap under it. */
const ROWS = 4;
/** The least and the most width of a column, and the width of the gap between two, in pixels. */
const COLUMN = "minmax(244px, 340px)";
const GAP = 52;
/** How far apart the lines beside the boxes are, in pixels. */
const RAIL = 14;

const vars = (values: Record<`--${string}`, string | number>) => values as React.CSSProperties;

type Shared = { selected?: string; canRun: boolean; now: number; name: Namer };

type Props = {
  map: ChainMap;
  /** The id of the open row, if any. */
  selected?: string;
  /** Whether the server holds a GitHub token, so that a chain can be started. */
  canRun: boolean;
  now: number;
};

export function ChainMapView({ map: { families, alone }, ...rest }: Props) {
  const all = [...families.flatMap((family) => family.nodes), ...alone];
  const shared: Shared = { ...rest, name: namer(all.flatMap(({ chain }) => chain?.steps ?? [])) };
  if (all.length === 0) return <p className="mu empty">No merge chain has anything left to merge.</p>;
  return (
    <>
      {families.length > 0 && (
        <section className="map" aria-labelledby="map-order">
          <h2 className="h" id="map-order">
            In this order
          </h2>
          {families.map((family) => (
            <FamilyGraph key={family.nodes[0].id} family={family} {...shared} />
          ))}
        </section>
      )}
      {alone.length > 0 && (
        <section className="map" aria-labelledby="map-any">
          <h2 className="h" id="map-any">
            {families.length > 0 ? "In any order" : "None of them waits for another"}
          </h2>
          <div className="alone" role="list">
            {alone.map((node) => (
              <Box key={node.id} node={node} {...shared} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function FamilyGraph({ family: { nodes, graph, lines, rails, loop }, ...shared }: { family: Family } & Shared) {
  const placeOf = new Map(graph.nodes.map((node) => [node.key, node]));
  const states = (which: "from" | "to", id: string) => lines.filter((line) => line[which] === id).map((line) => line.state);
  /** A line that ends at a chain says how that one stands to it. A stretch that carries on speaks for every chain further along it. */
  const stateOf = (from: string, column: number, lane: number): LineState => {
    const to = graph.nodes.find((node) => node.column === column && node.lane === lane)?.key;
    return lines.find((line) => line.from === from && line.to === to)?.state ?? together(states("from", from));
  };
  return (
    <div className="fam-at">
      <div className="fam-room">
        <div
          className="fam"
          role="list"
          style={vars({ "--wide": Array(graph.columns).fill(COLUMN).join(` ${GAP}px `), "--rails": `${rails.count * RAIL + 12}px` })}
        >
          {nodes.map((node, at) => {
            const { column, lane } = placeOf.get(node.id)!;
            const into = states("to", node.id);
            return (
              <Box
                key={node.id}
                node={node}
                into={into.length > 0 ? together(into) : undefined}
                after={lines.flatMap(({ from, to }) => (to === node.id ? [nodes.find(({ id }) => id === from)!.title] : []))}
                style={vars({ "--place": at * ROWS + 1, "--column": 2 * column + 1, "--lane": lane * ROWS + 1 })}
                {...shared}
              />
            );
          })}
          {/* From left to right. */}
          {graph.links.map(({ from, column, fromLane, toLane }) => {
            const [top, bottom] = [Math.min(fromLane, toLane), Math.max(fromLane, toLane)];
            return (
              <svg
                key={`${from}-${column}-${toLane}`}
                className={`across l-${stateOf(from, column + 1, toLane)}${top === bottom ? " flat" : ""}`}
                style={{ gridColumn: 2 * column + 2, gridRow: `${top * ROWS + 1} / ${bottom * ROWS + 2}` }}
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path d={fromLane === toLane ? "M0 50H100" : fromLane < toLane ? "M0 0C60 0 40 100 100 100" : "M0 100C60 100 40 0 100 0"} />
              </svg>
            );
          })}
          {graph.passes.map(({ from, column, lane }) => (
            <svg key={`${from}-${column}`} className={`across flat l-${together(states("from", from))}`} style={{ gridColumn: 2 * column + 1, gridRow: lane * ROWS + 1 }} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path d="M0 50H100" />
            </svg>
          ))}
          {/* From top to bottom. */}
          {rails.lines.map((line) => (
            <Rail key={`${line.from}-${line.to}`} line={line} count={rails.count} />
          ))}
        </div>
      </div>
      {loop && <p className="note">Some of these chains wait for each other, so not every line is drawn. A thread has to take one of the waits away.</p>}
    </div>
  );
}

function Rail({ line: { state, rail, start, end, branch }, count }: { line: RailLine; count: number }) {
  const leaves = branch ? start * ROWS + 1 : start * ROWS + 3;
  return <span className={`rail l-${state}${branch ? " branch" : ""}`} style={{ gridRow: `${leaves} / ${end * ROWS + 2}`, marginLeft: (count - 1 - rail) * RAIL }} aria-hidden="true" />;
}

type BoxProps = {
  node: MapNode;
  /** How the lines that lead to it stand together, when there are any. */
  into?: LineState;
  /** The titles of the chains the lines come from, for who cannot see them. */
  after?: string[];
  style?: React.CSSProperties;
} & Shared;

/** One chain: its row, where it stands, its steps, and its button. */
function Box({ node: { id, title, row, chain }, into, after = [], style, selected, canRun, now, name }: BoxProps) {
  const status = chain && chainStatus(chain, name, now);
  const open = id === selected;
  const can = {
    start: canRun && row !== null && chainAsks(row, chain ?? undefined, now) === "now",
    // Going past the reviews is pressed where it says which: on the row.
    waive: false,
    stop: canRun && chain !== null && chain.startedAt !== null && status!.state !== "done",
    check: false,
  };
  return (
    <div role="listitem" className={`cbox${into ? ` into l-${into}` : ""}${can.start ? " can" : ""}${open ? " sel" : ""}`} style={style}>
      <ViewLink path={`/r/${encodeURIComponent(id)}`} className="cbox-t" aria-current={open ? "true" : undefined}>
        {title}
      </ViewLink>
      {after.length > 0 && <span className="vh">Comes after {after.join(", ")}</span>}
      <p className="cbox-s">
        {status ? (
          <>
            <span className={`chip ${CHAIN_TONE[status.state]}`}>{status.label}</span>
            <span className="mu">
              {status.done} of {status.total} done
            </span>
          </>
        ) : (
          <>
            {row && <span className={`chip ${tone(row.status)}`}>{row.status}</span>}
            <span className="mu">No merge chain yet</span>
          </>
        )}
        {!row && <span className="chip t-idle">Archived</span>}
      </p>
      {chain && status!.state !== "done" && <Steps chain={chain} name={name} now={now} />}
      {status?.state === "blocked" && (
        <ul className="why bad">
          {status.why.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {(can.start || can.stop) && (
        <div className="cbox-b">
          <ChainButtons row={id} can={can} notNow={false} finished={false} />
        </div>
      )}
    </div>
  );
}

/** The height of a step's line and the width of a lane, in pixels. The stylesheet shares the first (.cstep) and the size of a mark (.cdot). */
const LINE = 26;
const LANE = 16;
/** The most that all lanes take. With more of them than fit, they are closer together, and the text keeps its room in the box. */
const LANES = 96;

const y = (line: number) => line * LINE + LINE / 2;

/** The steps of a chain, one on each line, tied together by what waits for what. */
function Steps({ chain, name, now }: { chain: Chain; name: Namer; now: number }) {
  const graph = chainGraph(chain);
  const { order, strokes } = downGraph(graph);
  const byKey = new Map(everyStep(chain).map((step) => [step.key, step]));
  const ways = openWays(chain, now);
  const holds = new Set(chain.waits.filter((wait) => waitState(wait, chain, now) === "standing").map((wait) => wait.key));
  const apart = Math.min(LANE, LANES / graph.lanes);
  const wide = (graph.lanes - 1) * apart + LANE;
  const x = (lane: number) => lane * apart + LANE / 2;
  const look = ({ from }: Stroke) => (from.every((key) => ways.has(key)) ? " open" : from.some((key) => holds.has(key)) ? " w-standing" : "");
  return (
    <div className="csteps" style={vars({ "--lanes": `${wide}px` })}>
      <svg width={wide} height={order.length * LINE} aria-hidden="true">
        {strokes.map((stroke) => {
          const [x1, y1, x2, y2] = [x(stroke.x1), y(stroke.y1), x(stroke.x2), y(stroke.y2)];
          const middle = (y1 + y2) / 2;
          return <path key={`${stroke.x1}-${stroke.y1}-${stroke.x2}-${stroke.y2}`} className={`way${look(stroke)}`} d={x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${middle} ${x2} ${middle} ${x2} ${y2}`} />;
        })}
      </svg>
      <ol>
        {order.map(({ key, lane }) => {
          const step = byKey.get(key)!;
          const at = { path: `/r/${encodeURIComponent(chain.rowId)}`, place: stepId(key) };
          if (isWait(step)) {
            const state = waitState(step, chain, now);
            return (
              <li key={key}>
                <ViewLink {...at} className={`cstep w-${state}`} title={step.why}>
                  <span className="cdot" style={{ left: lane * apart }}>
                    <Glyph mark={WAIT_MARK[state]} />
                  </span>
                  <span className="cstep-u">
                    Wait until <Until wait={step} now={now} />
                  </span>
                </ViewLink>
              </li>
            );
          }
          const { look, word } = stepLook(step);
          return (
            <li key={key}>
              <ViewLink {...at} className={`cstep k-${look}`} data-pull={prName(step)}>
                <span className="cdot" style={{ left: lane * apart }}>
                  <Glyph mark={MARK[look]} />
                </span>
                <span className="gn-n">{name(step)}</span>
                <span className="cstep-t">{step.title}</span>
                <span className="gn-w">{word}</span>
              </ViewLink>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
