import { expect, test } from "vitest";
import { type Button, BUTTONS, dpadAt, isDoubleTap, isPressed, merge, noPad, type Pad, padFrom, padState, REST, stickAt, type Sticks } from "./pad";

const pad = (held: Button[], sticks: Sticks = [0, 0, 0, 0]) => ({ held: new Set(held), sticks });

test("the seven bytes", () => {
  expect(padState(noPad())).toEqual(REST);
  expect([...padState(pad(["up", "start", "cross", "ps"], [-1, 1, 0.5, 2]))]).toEqual([0x18, 0x40, 1, 0, 255, 192, 255]);
  // Every bit is used once.
  expect([...padState(pad([...BUTTONS])).slice(0, 3)]).toEqual([255, 255, 1]);
  expect(new Set(BUTTONS).size).toBe(17);
  for (const b of BUTTONS) expect(BUTTONS.filter((x) => isPressed(padState(pad([b])), x))).toEqual([b]);
});

test("several at once: every button, and the furthest push of each axis", () => {
  const all = merge([pad(["cross"], [-1, 0.2, 0, 0]), pad(["cross", "l3"], [0.5, -0.3, 0, 1])]);
  expect([...all.held]).toEqual(["cross", "l3"]);
  expect(all.sticks).toEqual([-1, -0.3, 0, 1]);
  expect(merge([])).toEqual(noPad());
});

test("a stick goes all the way at the edge and no further", () => {
  expect(stickAt(0, 0, 40)).toEqual([0, 0]);
  expect(stickAt(20, 0, 40)).toEqual([0.5, 0]);
  expect(stickAt(0, -400, 40)).toEqual([0, -1]);
  const [x, y] = stickAt(300, 400, 40);
  expect([x.toFixed(2), y.toFixed(2)]).toEqual(["0.60", "0.80"]);
});

test("a thumb rolls over the D-pad", () => {
  expect(dpadAt(3, 3, 12)).toEqual([]);
  expect([[50, 5], [40, 40], [0, 50], [-40, 40], [-50, -5], [-40, -40], [0, -50], [40, -40]].map(([x, y]) => dpadAt(x!, y!, 12).join("+"))).toEqual([
    "right", "right+down", "down", "down+left", "left", "left+up", "up", "up+right",
  ]);
});

test("L3 and R3 are a quick tap and a touch", () => {
  expect(isDoubleTap(1000, 1100, 1300)).toBe(true);
  expect(isDoubleTap(1000, 1400, 1500)).toBe(false); // the first was held
  expect(isDoubleTap(1000, 1100, 1500)).toBe(false); // too late
  expect(isDoubleTap(1000, -1, 1100)).toBe(false); // not let go yet
  expect(isDoubleTap(0, -1, 100)).toBe(false); // never touched
});

test("what a phone sends is read as it was pressed", () => {
  const pad: Pad = { held: new Set(["cross", "ps", "left"] as const), sticks: [-1, 1, 0, 0.5] };
  const got = padFrom(padState(pad));
  expect([...got.held].sort()).toEqual(["cross", "left", "ps"]);
  got.sticks.forEach((v, i) => expect(Math.abs(v - pad.sticks[i]!)).toBeLessThan(0.01));
  expect(padFrom(REST)).toEqual(noPad());
});
