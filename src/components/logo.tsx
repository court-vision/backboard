import { MARK_BOXES, MARK_COLORS, MARK_FACE, MARK_PINS, MARK_PLATE, MARK_ROWS, MARK_SHADOW, SMALL_MARK_PX, markLayout } from "@/lib/mark";

/** The Rows mark (lib/mark.ts) at `size` px. Decorative: the link or heading around it names Backboard. */
export function LogoMark({ size }: { size: number }) {
  const c = MARK_COLORS;
  const { bulbs, litR, offR, offOpacity, pinR, pinOpacity } = markLayout(size < SMALL_MARK_PX);
  return (
    <svg className="logo-mark" viewBox="0 0 64 64" width={size} height={size} aria-hidden focusable="false">
      <rect x={MARK_SHADOW.x} y={MARK_SHADOW.y} width={MARK_SHADOW.size} height={MARK_SHADOW.size} rx={MARK_SHADOW.r} fill={c.shadow} />
      <rect
        x={MARK_FACE.x}
        y={MARK_FACE.y}
        width={MARK_FACE.size}
        height={MARK_FACE.size}
        rx={MARK_FACE.r}
        fill={MARK_PLATE}
        stroke={c.bulb}
        strokeWidth={MARK_FACE.rim}
      />
      {MARK_ROWS.map((b) => (
        <rect key={b.y} x={b.x} y={b.y} width={b.w} height={b.h} rx={b.r} fill={MARK_BOXES} />
      ))}
      {MARK_PINS.map(([x, y]) => (
        <circle key={`${x},${y}`} cx={x} cy={y} r={pinR} fill={c.bulb} fillOpacity={pinOpacity} />
      ))}
      {bulbs.map((b) =>
        b.lit ? (
          <circle key={`${b.x},${b.y}`} cx={b.x} cy={b.y} r={litR} fill={b.lit === "you" ? c.bulbAccent : c.bulb} />
        ) : (
          <circle key={`${b.x},${b.y}`} cx={b.x} cy={b.y} r={offR} fill={c.bulb} fillOpacity={offOpacity} />
        )
      )}
    </svg>
  );
}

/**
 * The mark and BACKBOARD as one word in Chakra Petch, BOARD set apart in gray, the way Court Vision sets VISION
 * beside its neutral mark. The word's size is the font size it inherits; `.logo-word` hides on phones in the
 * top bar, where the mark stands alone.
 */
export function Logo({ mark }: { mark: number }) {
  return (
    <span className="logo">
      <LogoMark size={mark} />
      <span className="logo-word" aria-hidden>
        BACK<span className="logo-gray">BOARD</span>
      </span>
    </span>
  );
}
