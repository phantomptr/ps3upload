import { expect, test } from "vitest";
import { Beat } from "./film";
import { drawnSize, Pace, PLAIN, readLook, steps, placeIn } from "./picture";
import network from "./shaders/upscale.glsl?raw";

test("a size for the screen", () => {
  const ps3 = { w: 480, h: 272 };
  expect(drawnSize(ps3, { w: 960, h: 900 })).toEqual({ w: 960, h: 544 });
  expect(drawnSize(ps3, { w: 5000, h: 3000 })).toEqual({ w: 1920, h: 1088 }); // more wins nothing
  expect(drawnSize(ps3, { w: 200, h: 100 })).toEqual(ps3);
  expect(drawnSize({ w: 640, h: 360 }, { w: 3840, h: 2160 }, 2048)).toEqual({ w: 2048, h: 1152 }); // a small graphics chip
});

test("the large pictures get their shape at once", () => {
  const ps3 = { w: 720, h: 480 };
  expect(drawnSize(ps3, { w: 1920, h: 1080 })).toEqual({ w: 1920, h: 1080 });
  expect(drawnSize(ps3, { w: 1920, h: 1200 })).toEqual({ w: 1920, h: 1080 });
  expect(drawnSize(ps3, { w: 300, h: 200 })).toEqual({ w: 853, h: 480 });
  expect(drawnSize(ps3, { w: 9000, h: 9000 }, 2048)).toEqual({ w: 2048, h: 1152 });
});

test("the PS3's 720 points are for a wide screen, whatever the window is", () => {
  expect(placeIn({ w: 1280, h: 800 }, 16 / 9)).toEqual({ left: 0, top: 40, w: 1280, h: 720 });
  expect(placeIn({ w: 2000, h: 900 }, 16 / 9)).toEqual({ left: 200, top: 0, w: 1600, h: 900 });
  expect(placeIn({ w: 2000, h: 900 }, 16 / 9, "fill")).toEqual({ left: 0, top: -112.5, w: 2000, h: 1125 });
  expect(placeIn({ w: 2000, h: 900 }, 16 / 9, "stretch")).toEqual({ left: 0, top: 0, w: 2000, h: 900 });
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
  expect(readLook('{"enhance":"off","sharpen":900,"brightness":-7.4,"contrast":-90,"colour":null}')).toEqual({ enhance: "off", sharpen: 100, brightness: -7, contrast: -50, colour: 0, motion: true, fit: "fit" });
  expect(readLook('{"motion":false}').motion).toBe(false);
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

test("when a picture between two others is due", () => {
  const beat = new Beat();
  expect(beat.came(1000)).toBe(false); // the first one
  expect(beat.came(1033)).toBe(true);
  expect(beat.place(1033, 2)).toBe(0.5);
  expect(beat.place(1043, 2)).toBe(0.5);
  expect(beat.place(1050, 2)).toBe(1);
  expect(beat.place(2000, 2)).toBe(1);
  expect([1033, 1041, 1050, 1058].map((now) => beat.place(now, 4))).toEqual([0.25, 0.5, 0.75, 1]);
  expect(beat.place(1033, 1)).toBe(1);
  expect(beat.quiet(1500)).toBe(false);
  expect(beat.quiet(1700)).toBe(true);
  expect(beat.came(1700)).toBe(false); // a hole before it
});

test("pictures of our own go before the sharp letters do", () => {
  const pace = new Pace(2);
  pace.steps = 2;
  for (let n = 0; n < 45; n++) pace.took(20, 2, false);
  expect([pace.most, pace.steps, pace.doubles]).toEqual([1, 1, 2]);
  for (let n = 0; n < 90; n++) pace.took(20, 2, false);
  expect(pace.doubles).toBe(2);
});

test("as many pictures as before once the device has time again, and rarer after each wrong try", () => {
  const pace = new Pace(2);
  // As the screen does it with every picture.
  const took = (rounds: number, ms: number) => {
    for (let n = 0; n < rounds * 45; n++) {
      pace.steps = Math.min(pace.most, 4);
      pace.took(ms, 2, false);
    }
  };
  pace.steps = 4;
  took(1, 9);
  expect(pace.most).toBe(2);
  took(9, 6); // fast enough for two, not for four
  expect(pace.most).toBe(2);
  took(2, 3);
  expect(pace.most).toBe(2);
  took(1, 3);
  expect(pace.most).toBe(4);
  took(1, 9);
  took(11, 3);
  expect(pace.most).toBe(2);
  took(1, 3);
  expect(pace.most).toBe(4);
  expect(pace.doubles).toBe(2);
});
