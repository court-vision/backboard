import { expect, test } from "bun:test";

import { ago } from "../ago";

test("how long ago, in the largest unit that fits", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const before = (minutes: number) => ago(new Date(now - minutes * 60_000).toISOString(), now);
  expect([0.5, 1, 59, 60, 23 * 60, 24 * 60].map(before)).toEqual(["now", "1m", "59m", "1h", "23h", "1d"]);
  expect([59, 60, 364, 365, 800].map((days) => before(days * 24 * 60))).toEqual(["59d", "2mo", "12mo", "1y", "2y"]);
  // A browser's clock can be a little behind the server's.
  expect(before(-2)).toBe("now");
});
