import { expect, test } from "vitest";
import { Flow } from "./film";
import wifi from "./fixtures/wifi.json";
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

/** What a screen with 60 pictures a second shows of pictures that came at these times. */
function watched(came: [clock: number, now: number, whole: boolean][], flow = new Flow(), taps: number[] = []) {
  const out: { now: number; moment: number }[] = [];
  const times: number[] = [];
  let n = 0;
  for (let now = came[0]![1]; now < came.at(-1)![1]; now += 1000 / 60) {
    for (; n < came.length && came[n]![1] <= now; n++) times.push(flow.came(came[n]![1], came[n]![0], came[n]![2], n === 0));
    if (taps[0] !== undefined && taps[0] <= now) {
      flow.press(taps[0], true);
      flow.press(taps.shift()! + 80, false);
    }
    out.push({ now, moment: flow.at(now, times.at(-1)!) });
  }
  const steps = out.slice(1).map((o, i) => o.moment - out[i]!.moment);
  const seconds = out.length / 60;
  let [stops, still] = [0, 0];
  for (const s of steps) {
    if (s < 1) still += 1;
    else {
      if (still >= 4) stops += 1;
      still = 0;
    }
  }
  return { out, back: steps.filter((s) => s < 0).length, stops: stops / seconds, jumps: steps.filter((s) => s > 50).length / seconds };
}
const mean = (all: number[]) => all.reduce((a, b) => a + b, 0) / all.length;

test("a real PS3's film over Wi-Fi goes on where it stood still once a second", () => {
  const came = (wifi as [number, number, number][]).map(([clock, now, whole]): [number, number, boolean] => [clock, now, whole === 1]);
  const { back, stops, jumps } = watched(came);
  expect(back).toBe(0);
  expect(stops).toBeLessThan(0.5);
  expect(jumps).toBeLessThan(0.15);
});

test("over a cable the film is hardly behind", () => {
  // The PS3's clock counts in steps of 21.33 ms.
  const came = Array.from({ length: 600 }, (_, n): [number, number, boolean] => [Math.floor((n * 1001) / 30 / 21.333) * 21.333, 500 + (n * 1001) / 30 + (n % 30 ? n % 3 : 8), n % 30 === 0]);
  const { out, back, stops, jumps } = watched(came);
  expect([back, stops, jumps]).toEqual([0, 0, 0]);
  expect(mean(out.slice(120).map((o) => o.now - 500 - o.moment))).toBeLessThan(50);
  const steps = out.slice(120).map((o, i) => o.moment - out[119 + i]!.moment);
  expect(mean(steps.map((s) => Math.abs(s - 1000 / 60)))).toBeLessThan(3);
});

test("after a tap the film catches up, and what is held is no tap", () => {
  const late = (n: number) => Math.max(0, 140 - (n % 30) * 33);
  const came = Array.from({ length: 900 }, (_, n): [number, number, boolean] => [(n * 1001) / 30, 500 + (n * 1001) / 30 + late(n), n % 30 === 0]);
  const behind = (o: { now: number; moment: number }) => o.now - 500 - o.moment;
  // In the middle between two whole pictures and later there is time for both.
  const tap = 500 + 600 * 33.37 + 640;
  const at = (all: { now: number; moment: number }[], now: number) => all.find((o) => o.now >= now)!;
  const usual = watched(came).out;
  const tapped = watched(came, new Flow(), [tap]).out;
  expect(behind(at(usual, tap + 250))).toBeGreaterThan(100);
  expect(behind(at(tapped, tap + 250))).toBeLessThan(70);
  const flow = new Flow();
  flow.press(tap - 4000, true);
  expect(behind(at(watched(came, flow).out, tap + 250))).toBeGreaterThan(100);
});

test("a new session has a clock of its own, and after a long stop the film does not hurry for seconds", () => {
  const flow = new Flow();
  for (let n = 0; n < 60; n++) flow.at(1000 + n * 33.37, flow.came(1000 + n * 33.37, n * 33.37, n % 30 === 0, n === 0));
  const first = flow.came(4000, 90_000, true, true);
  expect(flow.at(4001, first)).toBe(90_000);
  let time = first;
  for (let n = 1; n < 20; n++) flow.at(4000 + n * 33.37, (time = flow.came(4000 + n * 33.37, 90_000 + n * 33.37, false, false)));
  // A second in which nothing came, then all of it.
  for (let n = 20; n < 50; n++) time = flow.came(5700, 90_000 + n * 33.37, n === 30, false);
  const moment = flow.at(5701, time);
  expect(flow.jumped).toBe(true);
  expect(time - moment).toBeLessThan(200);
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
