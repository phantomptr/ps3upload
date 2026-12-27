import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Button, BUTTONS, isPressed, REST } from "../pad";
import { Input, type KeyPress, padFromKeys, pauseInput } from "./input";
import { Mouse } from "./mouse";
import type { Device } from "./profiles";
import { type Controls, readControls, USUAL_KEYS } from "./settings";
import { LASTS_MS, Turbo } from "./turbo";

let c: Controls;
let pads: Device[];
let busy: boolean;
let now: number;
let input: Input;
beforeEach(() => {
  [c, pads, busy, now] = [readControls(null), [], false, 1000];
  input = new Input({ controls: () => c, devices: () => pads, busy: () => busy, now: () => now });
});
afterEach(() => vi.unstubAllGlobals());

const press = (type: "keydown" | "keyup", code: string, mods: Partial<KeyPress> = {}) => {
  const preventDefault = vi.fn();
  const mine = input.key({ type, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, preventDefault, ...mods });
  return { mine, prevented: preventDefault.mock.calls.length > 0 };
};
const down = (code: string, mods?: Partial<KeyPress>) => press("keydown", code, mods);
const up = (code: string, mods?: Partial<KeyPress>) => press("keyup", code, mods);
const held = (state = input.read()): Button[] => BUTTONS.filter((b) => isPressed(state, b));
const sticks = (state = input.read()) => [...state.slice(3)];
const good = (pressed: number[], axes = [0, 0, 0, 0]): Device => ({
  id: "Good", index: 0, connected: true, mapping: "standard", axes,
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: 0 })),
});

test("keys press buttons and push the sticks", () => {
  expect(down("Enter")).toEqual({ mine: true, prevented: true });
  down("KeyW");
  down("KeyL");
  expect(held()).toEqual(["cross"]);
  expect(sticks()).toEqual([128, 0, 255, 128]);
  up("Enter");
  up("KeyW");
  expect(held()).toEqual([]);
  expect(sticks()).toEqual([128, 128, 255, 128]);
  expect(down("F9")).toEqual({ mine: false, prevented: false });
});

test("a key is let go also when Ctrl, Alt or Cmd is held by then", () => {
  for (const mod of ["ctrlKey", "altKey", "metaKey"]) {
    down("KeyX");
    expect(held()).toEqual(["cross"]);
    up("KeyX", { [mod]: true });
    expect(held(), mod).toEqual([]);
  }
  // With one of them it is a shortcut of the computer.
  expect(down("KeyX", { ctrlKey: true })).toEqual({ mine: false, prevented: false });
  expect(held()).toEqual([]);
});

test("a Mac tells of no key that is let go while Cmd is down", () => {
  down("KeyX");
  down("KeyW");
  down("MetaLeft", { metaKey: true });
  expect(input.read()).toEqual(REST);
});

test("typing into the page, or a window over it: nothing for the PS3, and no key is taken", () => {
  pads = [good([0], [1, 0, 0, 0])];
  down("KeyW");
  input.hold("ps", true);
  busy = true;
  expect(input.read()).toEqual(REST);
  expect(down("KeyX")).toEqual({ mine: false, prevented: false });
  busy = false;
  // What was held before does not come back; what is still held on the controller does.
  expect(held()).toEqual(["cross"]);
  expect(sticks()).toEqual([255, 128, 128, 128]);
});

test("paused by several", () => {
  pads = [good([1])];
  pauseInput("a", true);
  pauseInput("b", true);
  pauseInput("a", false);
  expect(input.read()).toEqual(REST);
  expect(down("Enter").mine).toBe(false);
  pauseInput("b", false);
  expect(held()).toEqual(["circle"]);
});

test("opposite keys cancel each other", () => {
  const pad = (...codes: string[]) => padFromKeys(codes, USUAL_KEYS);
  expect(pad("KeyA", "KeyD", "KeyI").sticks).toEqual([0, 0, 0, -1]);
  expect([...pad("ArrowLeft", "ArrowRight", "ArrowUp", "Enter").held]).toEqual(["up", "cross"]);
});

test("the player's own keys", () => {
  c = readControls({ keys: { KeyO: "triangle", ShiftLeft: "l3" } });
  down("KeyO");
  down("ShiftLeft");
  expect(down("Enter").mine).toBe(false);
  expect(held()).toEqual(["triangle", "l3"]);
});

test("everything together, and only controllers are remapped", () => {
  c = readControls({ buttons: { cross: "circle" } });
  pads = [good([0], [0.55, 0, 0, 0])];
  down("KeyX");
  input.touch.held.add("l1");
  input.touch.sticks = [-0.8, 0, 0, 0];
  expect(held()).toEqual(["cross", "circle", "l1"]);
  expect(sticks()[0]).toBe(26);
  input.clear();
  pads = [];
  expect(input.read()).toEqual(REST);
});

test("a tap on PS lasts long enough to be seen", () => {
  input.hold("ps", true);
  expect(held()).toEqual(["ps"]);
  now += 10;
  input.hold("ps", false);
  expect(held()).toEqual(["ps"]);
  now += 100;
  expect(held()).toEqual([]);
  // Held is held, and then gone at once.
  input.hold("ps", true);
  expect(held()).toEqual(["ps"]);
  now += 3000;
  expect(held()).toEqual(["ps"]);
  input.hold("ps", false);
  expect(held()).toEqual([]);
});

/** What the engine makes of the button states: how late the last one is. */
function engineDelay(changes: number[]): number {
  let free = 0;
  let late = 0;
  for (const at of changes) {
    late = Math.max(free, at) - at;
    free = Math.max(free, at) + LASTS_MS;
  }
  return late;
}

test("rapid fire", () => {
  const turbo = new Turbo();
  const run = (rate: number, frame: number, ms: number, extra: (at: number) => Button[] = () => []) => {
    const changes: number[] = [];
    let [presses, before] = [0, ""];
    for (let at = 0; at < ms; at += frame) {
      const out = turbo.apply(new Set<Button>(["cross", ...extra(at)]), ["cross"], rate, at);
      const state = [...out].sort().join();
      if (state === before) continue;
      if (out.has("cross") && !before.includes("cross")) presses++;
      before = state;
      changes.push(at);
      turbo.sent(at);
    }
    turbo.stop();
    return { presses, late: engineDelay(changes) };
  };
  for (const frame of [1000 / 60, 1000 / 144]) {
    for (const rate of [2, 5, 10]) {
      const { presses, late } = run(rate, frame, 10_000);
      expect(presses / 10, `${rate} at ${frame}`).toBeGreaterThan(rate * 0.88);
      expect(presses / 10).toBeLessThanOrEqual(rate + 0.4);
      expect(late).toBeLessThan(10);
    }
  }
  // Another button that is pressed all the time: rapid fire gives way, and nothing piles up in the engine.
  expect(run(10, 1000 / 60, 10_000, (at) => (at % 200 < 100 ? ["l1"] : [])).late).toBeLessThan(60);
});

test("rapid fire begins with a press, every time, and leaves the others alone", () => {
  c = readControls({ turbo: ["cross"], rate: 10 });
  down("KeyQ");
  down("Enter");
  expect(held()).toEqual(["cross", "l1"]);
  now += 50;
  expect(held()).toEqual(["l1"]);
  up("Enter");
  expect(held()).toEqual(["l1"]);
  now += 5;
  down("Enter");
  expect(held()).toEqual(["cross", "l1"]);
});

test("the mouse is the right stick", () => {
  const mouse = new Mouse();
  const set = readControls({ mouse: { on: true, speed: 2 } }).mouse;
  mouse.read(set, 0);
  mouse.move(-5, 10);
  const [, , x, y] = mouse.read(set, 0).sticks;
  expect([x, y]).toEqual([-0.25, 0.5]);
  expect(mouse.read({ ...set, invert: true }, 0).sticks[3]).toBe(-0.5);
  // It stops, and the stick goes back.
  expect(mouse.read(set, 400).sticks).toEqual([0, 0, 0, 0]);
  mouse.move(9999, 0);
  expect(mouse.read(set, 400).sticks[2]).toBe(1);
  expect(mouse.read(set, 1000).sticks[2]).toBe(0);
  mouse.press(0, true);
  mouse.press(1, true);
  expect([...mouse.read(set, 1000).held]).toEqual(["r1"]);
  expect([...mouse.read({ ...set, left: null }, 1000).held]).toEqual([]);
  mouse.stop();
  expect(mouse.read(set, 1000).held.size).toBe(0);
});

test("while it plays: only what changed is sent, and nothing stays held", () => {
  const listeners: Record<string, (e?: unknown) => void> = {};
  const target = { addEventListener: (type: string, f: () => void) => (listeners[type] = f) };
  let frame = () => {};
  vi.stubGlobal("window", target);
  vi.stubGlobal("document", { ...target, hidden: false, pointerLockElement: null });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => ((frame = f), 1));
  vi.stubGlobal("cancelAnimationFrame", () => (frame = () => {}));
  const sent: string[] = [];
  const stop = input.play((s) => void sent.push(held(s).join("+")));
  expect(sent).toEqual([""]);
  frame();
  pads = [good([3])];
  frame();
  frame();
  // Down and up between two frames.
  down("Enter");
  up("Enter");
  expect(sent).toEqual(["", "triangle", "cross+triangle", "triangle"]);
  pads = []; // it goes away
  frame();
  down("KeyQ");
  listeners.blur!();
  expect(sent.slice(4)).toEqual(["", "l1", ""]);
  frame();
  expect(sent).toHaveLength(7);
  stop();
  down("Enter");
  expect(sent).toHaveLength(7);
});
