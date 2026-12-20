/**
 * Backboard's mark, from the same family as Court Vision's scoreboard logo: a black plate with a light rim, a
 * pin in each corner and a hard shadow, lit in bulbs. Where Court Vision's plate holds two score boxes with CV,
 * Backboard's holds three stacked rows of work, each with its progress lit; the last row is the one on you.
 * James picked it ("Rows", with BACKBOARD in Chakra Petch) on 2026-12-20, in the neutral black, white and gray.
 *
 * Everything is on a 64 by 64 grid. Below SMALL_MARK_PX the rows drop to 7 bigger bulbs with no unlit ones, so
 * they still read at a tab's 16 px.
 */

export const MARK_PLATE = "#0b0c0e";
export const MARK_BOXES = "#20242a";
/** The neutral two-tone, as Court Vision's: white bulbs, the row on you in gray, a gray shadow. */
export const MARK_COLORS = { bulb: "#f4f4f1", bulbAccent: "#a4a8ae", shadow: "#6e7177" } as const;
/** The app icon's ground. */
export const ICON_GROUND = "#1a1b1e";
export const SMALL_MARK_PX = 40;

export const MARK_SHADOW = { x: 9, y: 9, size: 50, r: 8 } as const;
export const MARK_FACE = { x: 5, y: 5, size: 50, r: 8, rim: 2.4 } as const;
export const MARK_ROWS = [
  { x: 9.5, y: 14, w: 41, h: 8.6, r: 2.5 },
  { x: 9.5, y: 25.7, w: 41, h: 8.6, r: 2.5 },
  { x: 9.5, y: 37.4, w: 41, h: 8.6, r: 2.5 },
] as const;
export const MARK_PINS: readonly (readonly [number, number])[] = [
  [10.3, 10.3],
  [49.7, 10.3],
  [10.3, 49.7],
  [49.7, 49.7],
];

export interface Bulb {
  x: number;
  y: number;
  /** "on" lights it white, "you" in the accent (the row on you), null leaves it unlit. */
  lit: "on" | "you" | null;
}

export interface MarkLayout {
  bulbs: Bulb[];
  litR: number;
  offR: number;
  offOpacity: number;
  pinR: number;
  pinOpacity: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Every bulb: a row of them centred in each box, lit from the left as far as that row's progress. */
export function markLayout(small: boolean): MarkLayout {
  const count = small ? 7 : 11;
  const step = small ? 5.6 : 3.5;
  const lit = small ? [6, 4, 2] : [11, 7, 3];
  const x0 = 30 - ((count - 1) * step) / 2;
  const bulbs: Bulb[] = [];
  MARK_ROWS.forEach((row, j) => {
    const y = round2(row.y + row.h / 2);
    for (let i = 0; i < count; i++) {
      const on = i < lit[j];
      if (!on && small) continue;
      bulbs.push({ x: round2(x0 + i * step), y, lit: on ? (j === MARK_ROWS.length - 1 ? "you" : "on") : null });
    }
  });
  return small
    ? { bulbs, litR: 2.1, offR: 0, offOpacity: 0, pinR: 1.5, pinOpacity: 0.7 }
    : { bulbs, litR: 1.45, offR: 0.9, offOpacity: 0.13, pinR: 1.25, pinOpacity: 0.6 };
}

/** The mark as a standalone SVG document, for the icons drawn on the server. */
export function markSvg(small: boolean): string {
  const c = MARK_COLORS;
  const { bulbs, litR, offR, offOpacity, pinR, pinOpacity } = markLayout(small);
  const s = MARK_SHADOW;
  const f = MARK_FACE;
  const parts = [
    `<rect x="${s.x}" y="${s.y}" width="${s.size}" height="${s.size}" rx="${s.r}" fill="${c.shadow}"/>`,
    `<rect x="${f.x}" y="${f.y}" width="${f.size}" height="${f.size}" rx="${f.r}" fill="${MARK_PLATE}" stroke="${c.bulb}" stroke-width="${f.rim}"/>`,
    ...MARK_ROWS.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${b.r}" fill="${MARK_BOXES}"/>`),
    ...MARK_PINS.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="${pinR}" fill="${c.bulb}" fill-opacity="${pinOpacity}"/>`),
    ...bulbs.map((b) =>
      b.lit
        ? `<circle cx="${b.x}" cy="${b.y}" r="${litR}" fill="${b.lit === "you" ? c.bulbAccent : c.bulb}"/>`
        : `<circle cx="${b.x}" cy="${b.y}" r="${offR}" fill="${c.bulb}" fill-opacity="${offOpacity}"/>`
    ),
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${parts.join("")}</svg>`;
}
