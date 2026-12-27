import { expect, test } from "vitest";
import { Learner, type Look, pressOf, pushOf, STEPS, withExtra } from "./learn";
import { type Profile, STANDARD } from "./profiles";

const rest: Look = { buttons: Array(12).fill(0) as number[], axes: [0, 0, -1, 9 / 7] };
const now = (button: number | null, axes: Record<number, number> = {}): Look => ({
  buttons: rest.buttons.map((_, i) => (i === button ? 1 : 0)),
  axes: Object.assign([...rest.axes], axes),
});

test("what is pressed", () => {
  expect(pressOf(rest, rest)).toBeNull();
  expect(pressOf(rest, now(4, { 0: 0.9 }))).toEqual({ b: 4 });
  // The D-pad on one axis: also the one that is near its rest.
  expect(pressOf(rest, now(null, { 3: -1 }))).toEqual({ h: 3, at: 0 });
  expect(pressOf(rest, now(null, { 3: 5 / 7 }))).toEqual({ h: 3, at: 6 });
  expect(pressOf(rest, now(null, { 2: 1 }))).toEqual({ a: 2, d: 1, rest: -1 });
  expect(pressOf(rest, now(null, { 1: -0.9 }))).toEqual({ a: 1, d: -1 });
  expect(pressOf(rest, now(null, { 1: -0.4 }))).toBeNull();
  expect(pushOf(rest, now(null, { 0: 0.9, 1: 0.7 }))).toEqual({ a: 0 });
  expect(pushOf(rest, now(null, { 1: -1 }))).toEqual({ a: 1, inv: true });
  expect(pushOf(rest, now(null, { 3: -1 }))).toBeNull();
});

test("one button after the other", () => {
  const l = new Learner();
  expect(STEPS[l.step]).toBe("cross");
  expect(l.feed(rest)).toBe(false);
  expect(l.feed(now(7))).toBe(true);
  expect(STEPS[l.step]).toBe("circle");
  // Still held: that is no answer to the next one.
  expect(l.feed(now(7))).toBe(false);
  expect(l.feed(now(3))).toBe(false);
  l.feed(rest);
  expect(l.feed(now(3))).toBe(true);
  // Wrong: back, and once more.
  l.go(-1);
  expect(STEPS[l.step]).toBe("circle");
  l.feed(rest);
  l.feed(now(6));
  while (STEPS[l.step] !== 1) l.go(1);
  l.feed(rest);
  l.feed(now(null, { 0: -1 }));
  while (!l.done) l.go(1);
  expect(l.feed(now(1))).toBe(false);

  const p = l.profile(STANDARD);
  const from = (b: string) => p.buttons.filter(([x]) => x === b).map(([, s]) => s);
  expect(from("cross")).toEqual([{ b: 7 }]);
  expect(from("circle")).toEqual([{ b: 6 }]);
  // Skipped: as before, but not on a button that does something else now.
  expect(from("square")).toEqual([{ b: 2 }]);
  expect(from("r2")).toEqual([]);
  expect(p.sticks).toEqual([{ a: 0 }, { a: 0, inv: true }, { a: 2 }, { a: 3 }]);
});

test("an extra button presses one thing only", () => {
  const p: Profile = withExtra(withExtra(STANDARD, "cross", { b: 20 }), "l3", { b: 20 });
  expect(p.buttons.filter(([, s]) => "b" in s && s.b === 20)).toEqual([["l3", { b: 20 }]]);
  expect(p.buttons.filter(([b]) => b === "l3")).toHaveLength(2);
});
