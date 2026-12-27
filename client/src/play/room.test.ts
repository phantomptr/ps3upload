import { expect, test } from "vitest";
import { fit, keepInside, roomFor } from "./room";

test("fits small phones and tablets", () => {
  expect(fit(844, 390, "over")).toBe(1);
  expect(fit(568, 320, "over")).toBe(0.7);
  expect(fit(1366, 1024, "over")).toBe(1.4);
  expect(fit(0, 0, "under")).toBe(1);
});

test("small, medium and large, but never over each other", () => {
  expect(roomFor(844, 390, "over", "s").k).toBe(0.85);
  expect(roomFor(844, 390, "over", "m").k).toBe(1);
  const large = roomFor(844, 390, "over", "l").k;
  expect(large).toBeGreaterThan(1);
  expect(10 + 190 * large).toBeLessThanOrEqual(0.58 * 390);
  expect(roomFor(390, 623, "under", "m")).toEqual({ k: 1, short: false });
  expect(roomFor(0, 0, "over", "l").k).toBe(1.15);
});

test("too little room under the picture: the sticks go beside SELECT and START", () => {
  // A folding phone, opened: nearly square.
  const folding = roomFor(673, 841 - 381, "under", "l");
  expect(folding.short).toBe(true);
  // A narrow one has no room beside them: all of it gets smaller.
  const narrow = roomFor(320, 387, "under", "l");
  expect(narrow.short).toBe(false);
  expect(narrow.k).toBeLessThan(0.93);
});

test("a moved part stays in the room", () => {
  const home = { x: 10, y: 20, w: 100, h: 50 };
  expect(keepInside(home, 400, 300, [30, 40])).toEqual([30, 40]);
  expect(keepInside(home, 400, 300, [-999, 999])).toEqual([-10, 230]);
  expect(keepInside({ ...home, w: 500 }, 400, 300, [60, 0])).toEqual([-10, 0]);
  expect(keepInside(undefined, 400, 300, [30, 40])).toEqual([30, 40]);
});
