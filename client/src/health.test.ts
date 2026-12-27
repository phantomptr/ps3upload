import { expect, test } from "vitest";
import type { Clock, Status } from "./api";
import { findings } from "./screens/Health";
import { nextLook } from "./status";

const clock = (more: Partial<Clock>): Clock => ({
  state: "right", minutes: 0, shown: 3, world: 3, zone: 0, itself: false, mended: false, keep: false, ended: false, ...more,
});
const status = (more: Partial<Status>, cpu = 60): Status => ({
  helper: "0.0.12", webman: null, firmware: null, game: null, uptime: null, runtime: null,
  sensors: { cpu_c: cpu, rsx_c: 50, fan_percent: 30, fan_taken: false },
  volumes: [{ path: "/dev_hdd0", free: 50e9 }], web_commands: true, can_install: true,
  starts_with_ps3: true, running: null, disc: null, ...more,
  fan: more.fan === undefined ? { choice: "auto", holder: "ps3", keep: null, trouble: false } : more.fan,
  clock: more.clock === undefined ? clock({}) : more.clock,
});
const tones = (s: Status) => findings(s, undefined, null).map((f) => f.tone);

test("a PS3 that is all right has nothing to complain about", () => {
  expect(tones(status({}))).toEqual(["good", "good", "good", "good"]);
});

test("says what is wrong, the worst first", () => {
  const all = findings(status({ clock: clock({ state: "off", minutes: 60 }), volumes: [{ path: "/dev_hdd0", free: 1e9 }] }, 78), null, [
    { path: "a", name: "a", kind: "package", size: 5e9, modified: "" },
  ]);
  expect(all.map((f) => f.tone)).toEqual(["bad", "warn", "warn", "tip", "tip", "good"]);
  expect(all[0]!.to).toBe("storage");
  expect(all.some((f) => f.title.includes("60"))).toBe(true);
  expect(tones(status({}, 85))[0]).toBe("bad");
});

test("offers what helps, and only then", () => {
  const does = (s: Status) => findings(s, undefined, null).flatMap((f) => f.does ?? []);
  expect(does(status({}))).toEqual([]);
  expect(does(status({}, 78))).toEqual(["smart"]);
  expect(does(status({ fan: null }, 78))).toEqual([]);
  expect(does(status({ fan: { choice: "cool", holder: "ours", keep: 60, trouble: false } }, 78))).toEqual([]);
  expect(does(status({ clock: clock({ state: "off", minutes: 120 }) }))).toEqual(["clock"]);
  expect(does(status({ clock: clock({ state: "lost" }) }))).toEqual(["look_after"]);
});

test("the owner's PS3: its menu shows the right time", () => {
  const all = findings(status({ clock: clock({ state: "zone", minutes: 60, shown: -54, world: -3654, zone: 60 }) }, 67), undefined, null);
  expect(all.map((f) => f.tone)).toEqual(["tip", "good", "good", "good"]);
});

test("a clock that was mended still tells about the battery", () => {
  const all = findings(status({ clock: clock({ mended: true }) }), undefined, null);
  expect(all[0]!.body).toContain("CR2032");
  expect(all.map((f) => f.tone)).toEqual(["tip", "good", "good", "good"]);
});

test("what an old helper does not say is not judged", () => {
  const all = findings(status({ clock: null, starts_with_ps3: null, volumes: [] }), undefined, null);
  expect(all).toHaveLength(2);
});

test("asks again soon when an answer is missing or a name is not known yet", () => {
  const usual = nextLook(status({}), 0);
  expect(nextLook(null, 1)).toBeLessThan(3000);
  expect(nextLook(status({}), 2)).toBe(usual);
  const game = (id: string | null) => status({ running: { state: "game", id, title: null } });
  expect(nextLook(game(null), 0)).toBeGreaterThan(8000);
  expect(nextLook(game(null), 0)).toBeLessThan(usual);
  expect(nextLook(game("BLUS30000"), 0)).toBe(usual);
});
