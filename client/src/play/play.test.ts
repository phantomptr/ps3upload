import { expect, test } from "vitest";
import { clipKind } from "./clip";
import { cornerOf } from "./Mini";
import { RpRing } from "./ring.worklet.js";
import { readSound } from "./sound";

test("the sound as it was chosen, and nothing odd", () => {
  const first = { volume: 1, muted: false, buffer: 60 };
  for (const odd of [null, "", "no", "null", '{"volume":7,"muted":"x","buffer":61}']) expect(readSound(odd)).toEqual(first);
  expect(readSound('{"volume":0.4,"muted":true,"buffer":120}')).toEqual({ volume: 0.4, muted: true, buffer: 120 });
  expect(readSound(null, "0.25").volume).toBe(0.25); // from before
});

test("a clip in the best kind this browser makes", () => {
  expect(clipKind((k) => k.startsWith("video/webm"))).toBe("video/webm;codecs=vp9,opus");
  expect(clipKind(() => true)).toContain("mp4");
  expect(clipKind(() => false)).toBeNull();
});

test("the small window goes into the nearest corner", () => {
  expect(cornerOf(10, 10, 800, 600)).toBe("top-left");
  expect(cornerOf(700, 590, 800, 600)).toBe("bottom-right");
});

test("sound that comes too fast does not stay late", () => {
  const ring = new RpRing(48000, 48000);
  ring.setTarget(2880);
  const out = [new Float32Array(128), new Float32Array(128)];
  for (let n = 0; n < 40; n++) ring.push([new Float32Array(1024).fill(0.5)], 1);
  for (let n = 0; n < 50; n++) ring.pull(out, 128);
  expect(ring.stats().ms).toBeLessThan(180);
  expect(out[0]![0]).toBeCloseTo(0.5, 2);
});
