/**
 * The small marks that say how something stands: a check, a reviewer, a step of a merge chain. The
 * words beside a mark say it too, so the mark is hidden from a screen reader.
 */

export type Mark = "yes" | "no" | "running" | "ready" | "empty" | "skipped" | "clock";

const SHAPE: Record<Mark, React.ReactNode> = {
  yes: <path d="M2.6 6.4l2.3 2.3 4.5-5.1" />,
  no: <path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8" />,
  // A ring with a gap that turns.
  running: <path d="M6 1.9a4.1 4.1 0 1 1-4.1 4.1" />,
  ready: <circle cx="6" cy="6" r="3.2" className="dot" />,
  empty: <circle cx="6" cy="6" r="3.6" />,
  skipped: <path d="M3 6h6" />,
  clock: <path d="M6 1.6a4.4 4.4 0 1 0 .01 0M6 3.7V6l1.7 1.1" />,
};

export function Glyph({ mark }: { mark: Mark }) {
  return (
    <svg className={`gly g-${mark}`} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      {SHAPE[mark]}
    </svg>
  );
}
