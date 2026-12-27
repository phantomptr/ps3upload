import { expect, test } from "vitest";
import type { Clock } from "./api";
import { clockState } from "./care";

const clock = (shown: number | null, world: number, zone: number | null, more: Partial<Clock> = {}): Clock => ({
  shown, world, zone, lost: false, itself: false, mended: false, keep: false, ended: false, ...more,
});

test("what the PS3 shows counts, not what it has inside", () => {
  expect(clockState(clock(-54, -3654, 60))).toEqual({ state: "zone", minutes: 60 });
  expect(clockState(clock(12, 12, 0)).state).toBe("right");
  expect(clockState(clock(-32400, 5, -540))).toEqual({ state: "elsewhere", minutes: 540 });
  expect(clockState(clock(-7200, -7200, 0))).toEqual({ state: "off", minutes: 120 });
  expect(clockState(clock(-300, -3900, 60))).toEqual({ state: "off", minutes: 5 });
});

test("one that was reset is not a little wrong", () => {
  expect(clockState(clock(-7e8, -7e8, 0, { lost: true })).state).toBe("lost");
  expect(clockState(clock(null, -7e8, null, { lost: true })).state).toBe("lost");
  expect(clockState(clock(null, 4000, null)).state).toBe("unknown");
});
