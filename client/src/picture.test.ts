import { expect, test } from "vitest";
import { drawnSize, PLAIN, readLook, steps } from "./picture";
import network from "./shaders/upscale.glsl?raw";

test("a size for the screen", () => {
  const ps3 = { w: 480, h: 272 };
  expect(drawnSize(ps3, { w: 960, h: 900 })).toEqual({ w: 960, h: 544 });
  expect(drawnSize(ps3, { w: 5000, h: 3000 })).toEqual({ w: 1920, h: 1088 }); // more wins nothing
  expect(drawnSize(ps3, { w: 200, h: 100 })).toEqual(ps3);
});

test("only what can be is taken from the settings", () => {
  for (const odd of [null, "", "no", "null", "[]", '{"enhance":"magic","sharpen":"x"}']) expect(readLook(odd)).toEqual(PLAIN);
  expect(readLook('{"enhance":"off","sharpen":900,"brightness":-7.4,"contrast":-90,"colour":null}')).toEqual({ enhance: "off", sharpen: 100, brightness: -7, contrast: -50, colour: 0 });
});

test("the passes of the network", () => {
  const all = steps(network);
  expect(all.length).toBeGreaterThan(6);
  const known = new Set(["MAIN"]);
  for (const s of all) {
    expect(s.reads.every((r) => known.has(r)), s.writes).toBe(true);
    expect(s.code).toContain("vec4 hook()");
    known.add(s.writes);
  }
  expect(all.map((s) => s.by)).toEqual([...all.slice(1).map(() => 1), 2]);
  expect(all.at(-1)!.writes).toBe("MAIN");
});
