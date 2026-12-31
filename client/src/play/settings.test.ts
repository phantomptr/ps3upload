import { afterEach, expect, test, vi } from "vitest";
import { BUTTONS } from "../pad";
import { bind, keysFor, readControls, STICK_PUSHES, USUAL_KEYS } from "./settings";

const usual = readControls(null);

test("nothing kept, or nonsense: the usual", () => {
  for (const v of [undefined, 7, "x", [], { keys: 5, pads: "x", buttons: [1], turbo: {}, rate: "9", screen: null, mouse: 3 }]) expect(readControls(v)).toEqual(usual);
  expect(usual).toMatchObject({ keys: null, combo: false, turbo: [], screen: { show: "auto", size: "m", opacity: 1, buzz: true, float: false }, mouse: { on: false, left: "r1" } });
});

test("a damaged part is left out, the rest is kept", () => {
  const good = { buttons: [["cross", { b: 3 }], ["up", { h: 9, at: 0 }], ["l2", { a: 4, d: 1, rest: -1 }]], sticks: [{ a: 0 }, { a: 1, inv: true }, null, { a: 9, hat: "y" }] };
  const read = readControls({
    keys: { KeyA: "cross", KeyB: "jump", KeyC: "lx-", KeyD: 5 },
    pads: {
      ok: { profile: good, dead: [0.2, 5] },
      "half a profile": { profile: { buttons: [["cross", { b: -1 }], ["what", { b: 1 }], ["circle", { a: 1, d: 1, rest: 1 }]], sticks: [] } },
      empty: {},
      "no zones": { dead: ["x", null] },
    },
    buttons: { cross: "circle", circle: null, square: "square", start: "jump", jump: "cross" },
    combo: 1,
    turbo: ["cross", "ps", "x", "cross"],
    rate: 99,
    screen: { show: "sometimes", size: "l", opacity: 0, buzz: false, float: true, places: { upright: { dpad: [0.1, 7], nose: [0, 0], ps: "x" }, sideways: 4 } },
    mouse: { on: true, speed: Number.NaN, invert: true, left: null, right: "x" },
  });
  expect(read).toEqual({
    keys: { KeyA: "cross", KeyC: "lx-" },
    pads: { ok: { profile: good, dead: [0.2, 0.9] }, "half a profile": { profile: { buttons: [["circle", { a: 1, d: 1 }]], sticks: [null, null, null, null] } }, "no zones": { dead: [0.1, 0.1] } },
    buttons: { cross: "circle", circle: null },
    combo: false,
    turbo: ["cross"],
    rate: 10,
    screen: { show: "auto", size: "l", opacity: 0.25, buzz: false, float: true, places: { upright: { dpad: [0.1, 1] }, sideways: {} } },
    mouse: { on: true, speed: 1, invert: true, left: null, right: "l1" },
    macros: [],
    games: {},
    aside: [],
  });
  // What was read is kept as it is.
  expect(readControls(JSON.parse(JSON.stringify(read)))).toEqual(read);
});

test("the usual keys reach every button and every way of the sticks", () => {
  for (const action of [...BUTTONS, ...STICK_PUSHES]) expect(keysFor(USUAL_KEYS, action), action).not.toEqual([]);
});

test("a new key takes the place of the old one, and from what it did before", () => {
  const keys = bind(USUAL_KEYS, "cross", "KeyW");
  expect(keysFor(keys, "cross")).toEqual(["KeyW"]);
  expect(keysFor(keys, "ly-")).toEqual([]);
  expect(keys.KeyX).toBeUndefined();
  expect(USUAL_KEYS.KeyX).toBe("cross");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});
test("kept in one place, and a browser that keeps nothing still plays", async () => {
  const kept = new Map([["ps3upload.controls", "{broken"]]);
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  const mod = await import("./settings");
  expect(mod.controls()).toEqual(usual);
  mod.setControls({ combo: true });
  mod.setPad("A", { dead: [0.3, 0] });
  mod.setPad("A", { profile: { buttons: [["cross", { b: 1 }]], sticks: [null, null, null, null] } });
  expect(mod.controls().pads.A).toMatchObject({ dead: [0.3, 0], profile: { buttons: [["cross", { b: 1 }]] } });
  expect(readControls(JSON.parse(kept.get("ps3upload.controls")!))).toEqual(mod.controls());
  mod.setPad("A", { profile: undefined, dead: undefined });
  expect(mod.controls().pads).toEqual({});
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("full"); } });
  mod.setControls({ rate: 5 });
  expect(mod.controls().rate).toBe(5);
});

test("a game can have controls of its own", async () => {
  const { controls, setControls, setGame, ownControls } = await import("./settings");
  setControls({ rate: 5, turbo: ["cross"] });
  setGame({ id: "BLES01976", title: "Minecraft" });
  setControls({ rate: 6 }); // not of its own yet: for all
  ownControls(true);
  setControls({ rate: 9, screen: { ...controls().screen, size: "l" } });
  expect([controls().rate, controls().screen.size]).toEqual([9, "l"]);
  setGame(null);
  // The on-screen controller is the same everywhere.
  expect([controls().rate, controls().turbo, controls().screen.size]).toEqual([6, ["cross"], "l"]);
  setGame({ id: "BLES01976", title: "Minecraft" });
  expect(controls().rate).toBe(9);
  expect(readControls(JSON.parse(JSON.stringify(controls()))).games["BLES01976"]?.rate).toBe(9);
  ownControls(false);
  expect(controls().rate).toBe(6);
  setControls({ rate: 7 }); // for all again
  ownControls(true); // what was made for it is still there
  expect(controls().rate).toBe(9);
  ownControls(false);
  expect(controls().rate).toBe(7);
  expect(readControls(JSON.parse(JSON.stringify(controls()))).aside).toEqual(["BLES01976"]);
  setGame({ id: "../x", title: "" });
  ownControls(true);
  expect(Object.keys(controls().games)).toEqual(["BLES01976"]);
});
