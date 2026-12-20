import { describe, expect, test } from "bun:test";

import { MARK_COLORS, MARK_ROWS, markLayout, markSvg } from "@/lib/mark";

describe("the Rows mark", () => {
  test("lights 11, 7 and 3 of 11 bulbs, the last row on you", () => {
    const { bulbs } = markLayout(false);
    expect(bulbs.length).toBe(33);
    const lit = MARK_ROWS.map((row) => bulbs.filter((b) => b.y > row.y && b.y < row.y + row.h && b.lit).length);
    expect(lit).toEqual([11, 7, 3]);
    expect(bulbs.filter((b) => b.lit === "you").length).toBe(3);
  });

  test("drops to 7 bigger bulbs a row, only the lit ones, when small", () => {
    const { bulbs, offR } = markLayout(true);
    expect(bulbs.every((b) => b.lit !== null)).toBe(true);
    expect(bulbs.length).toBe(6 + 4 + 2);
    expect(offR).toBe(0);
  });

  for (const small of [false, true]) {
    test(`keeps every bulb inside its row, the row centred (${small ? "small" : "large"})`, () => {
      const { bulbs, litR } = markLayout(small);
      const all = markLayout(false).bulbs;
      for (const b of bulbs) {
        const row = MARK_ROWS.find((r) => b.y > r.y && b.y < r.y + r.h);
        expect(row).toBeDefined();
        if (!row) continue;
        expect(b.x - litR).toBeGreaterThan(row.x);
        expect(b.x + litR).toBeLessThan(row.x + row.w);
        expect(b.y - litR).toBeGreaterThan(row.y);
        expect(b.y + litR).toBeLessThan(row.y + row.h);
      }
      const xs = all.map((b) => b.x);
      expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(MARK_ROWS[0].x + MARK_ROWS[0].w / 2, 5);
    });
  }

  test("draws a standalone SVG in the neutral colors", () => {
    const svg = markSvg(false);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    for (const c of Object.values(MARK_COLORS)) expect(svg).toContain(c);
  });
});
