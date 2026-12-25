import { expect, test } from "vitest";
import { fit } from "./Controller";
import { isDoubleTap, isPressed, noTouch, padState, REST, stickAt } from "./pad";

test("the drawn controller and a real one together", () => {
  const touch = noTouch();
  expect(padState(touch.held, null, touch.sticks)).toEqual(REST);
  touch.held.add("cross").add("l3");
  touch.sticks[0] = -1;
  const real = { buttons: [{ pressed: false }, { pressed: true }], axes: [1, 0, 0, 1] };
  const both = padState(touch.held, real, touch.sticks);
  // The finger has the left stick; the right one is the real controller's.
  expect([...both.slice(3)]).toEqual([0, 128, 128, 255]);
  expect((["cross", "circle", "l3", "r3", "ps"] as const).map((b) => isPressed(both, b))).toEqual([true, true, true, false, false]);
});

test("a stick goes all the way at the edge and no further", () => {
  expect(stickAt(0, 0, 40)).toEqual([0, 0]);
  expect(stickAt(20, 0, 40)).toEqual([0.5, 0]);
  expect(stickAt(0, -400, 40)).toEqual([0, -1]);
  const [x, y] = stickAt(300, 400, 40);
  expect([x.toFixed(2), y.toFixed(2)]).toEqual(["0.60", "0.80"]);
});

test("L3 and R3 are a quick tap and a touch", () => {
  expect(isDoubleTap(1000, 1100, 1300)).toBe(true);
  expect(isDoubleTap(1000, 1400, 1500)).toBe(false); // the first was held
  expect(isDoubleTap(1000, 1100, 1500)).toBe(false); // too late
  expect(isDoubleTap(1000, -1, 1100)).toBe(false); // not let go yet
  expect(isDoubleTap(0, -1, 100)).toBe(false); // never touched
});

test("fits small phones and tablets", () => {
  expect(fit(844, 390, "over")).toBe(1);
  expect(fit(568, 320, "over")).toBe(0.7);
  expect(fit(1366, 1024, "over")).toBe(1.4);
  expect(fit(0, 0, "under")).toBe(1);
});
