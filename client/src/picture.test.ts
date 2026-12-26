import { expect, test } from "vitest";
import { drawnSize, Pace, PLAIN, readLook, steps, wideIn } from "./picture";
import network from "./shaders/upscale.glsl?raw";

test("a size for the screen", () => {
  const ps3 = { w: 480, h: 272 };
  expect(drawnSize(ps3, { w: 960, h: 900 })).toEqual({ w: 960, h: 544 });
  expect(drawnSize(ps3, { w: 5000, h: 3000 })).toEqual({ w: 1920, h: 1088 }); // more wins nothing
  expect(drawnSize(ps3, { w: 200, h: 100 })).toEqual(ps3);
  expect(drawnSize({ w: 640, h: 360 }, { w: 3840, h: 2160 }, 2048)).toEqual({ w: 2048, h: 1152 }); // a small graphics chip
});

test("the PS3's 720 points are for a wide screen, whatever the window is", () => {
  expect(wideIn({ w: 1280, h: 800 })).toEqual({ left: 0, top: 40, w: 1280, h: 720 });
  expect(wideIn({ w: 2000, h: 900 })).toEqual({ left: 200, top: 0, w: 1600, h: 900 });
});

test("less to do only for a device that is too slow, and one step at a time", () => {
  const pace = new Pace(2);
  const took = (times: number, ms: number, doubles = pace.doubles, hidden = false) => {
    for (let n = 0; n < times; n++) pace.took(ms, doubles, hidden);
  };
  took(500, 5);
  took(500, 200, 2, true); // nobody looks: the browser's clock is slow, not the graphics chip
  took(20, 90); // for a moment something else was going on
  took(30, 5);
  expect(pace.doubles).toBe(2);
  took(60, 60);
  expect(pace.doubles).toBe(1);
  took(44, 60, 2); // from before
  took(44, 60, 1);
  expect(pace.doubles).toBe(1);
  took(1, 60);
  expect(pace.doubles).toBe(0);
  took(100, 60);
  expect(pace.doubles).toBe(0);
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
