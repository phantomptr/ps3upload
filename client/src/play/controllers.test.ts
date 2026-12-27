import { expect, test } from "vitest";
import type { Button } from "../pad";
import { AT_END_MS, Controllers, deadZone, IN_MIDDLE_MS, kindOf, remap } from "./controllers";
import { identity, known, shortName, systemOf, tableLine } from "./known";
import { PAD_MAPS, PAD_TABLE } from "./padTable";
import { type Device, hatPlace } from "./profiles";
import { type Controls, readControls } from "./settings";

const usual = readControls(null);
const HAT_REST = 9 / 7;
const hat = (at: number) => -1 + (at * 2) / 7;

function device(axes: number[], pressed: number[] = [], more: Partial<Device> = {}): Device {
  return {
    id: "Some pad", index: 0, connected: true, mapping: "", axes,
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
    ...more,
  };
}
const standard = (axes: number[], pressed: number[] = [], more: Partial<Device> = {}) => device(axes, pressed, { mapping: "standard", id: "Good pad", ...more });
const reader = (system: "m" | "w" | "l" | null = "m") => new Controllers(() => system);
const held = (r: Controllers, g: Device, c: Controls = usual) => [...r.read([g], c, 0).held].sort();

test("the browser's own order", () => {
  const all = reader().read([standard([-1, 0, 0, 0.55], [0, 12, 16])], usual, 0);
  expect([...all.held]).toEqual(["cross", "up", "ps"]);
  expect(all.sticks.map((v) => +v.toFixed(3))).toEqual([-1, 0, 0, 0.5]);
  expect(reader().read([], usual, 0).held.size).toBe(0);
});

test("a round dead zone, and past it no jump", () => {
  expect(deadZone(0.06, 0.06, 0.1)).toEqual([0, 0]);
  const [x, y] = deadZone(0.08, 0.08, 0.1);
  expect(x).toBeGreaterThan(0);
  expect(x).toBeLessThan(0.02);
  expect(x).toBe(y);
  expect(deadZone(1, 0, 0.9)).toEqual([1, 0]);
  expect(deadZone(0, 0, 0)).toEqual([0, 0]);
  // Each stick its own: a worn right one that rests at 0.8.
  const c = readControls({ pads: { "Good pad": { dead: [0, 0.85] } } });
  expect(reader().read([standard([0.05, 0, 0, 0.8])], c, 0).sticks).toEqual([0.05, 0, 0, 0]);
});

test("several controllers are one", () => {
  const r = reader();
  const read = (a: Device, b: Device) => r.read([a, b], usual, 0);
  read(standard([0, 0, 0, 0]), standard([0, 0, 0, 0], [], { index: 1 }));
  const all = read(standard([-1, 0, 0, 0], [0]), standard([0.4, 1, 0, 0], [5], { index: 1 }));
  expect([...all.held]).toEqual(["cross", "r1"]);
  expect(all.sticks).toEqual([-1, 1, 0, 0]);
});

test("tells on which one a button was pressed last", () => {
  const r = reader();
  const read = (a: number[], b: number[]) => (r.read([standard([0, 0, 0, 0], a), device([0, 0, 0, 0], b, { index: 1 })], usual, 0), r.latest);
  expect(read([], [])).toBeNull();
  expect(read([0], [])).toBe("0 Good pad");
  expect(read([0], [3])).toBe("1 Some pad");
  // Still held on both: nothing new.
  expect(read([0], [3])).toBe("1 Some pad");
  expect(read([0], [])).toBe("1 Some pad");
  expect(read([], [])).toBe("1 Some pad");
  expect(read([1], [])).toBe("0 Good pad");
});

test("one that goes away holds nothing", () => {
  const r = reader();
  expect(held(r, standard([1, 0, 0, 0], [0]))).toEqual(["cross"]);
  expect(r.read([], usual, 16)).toEqual({ held: new Set(), sticks: [0, 0, 0, 0] });
});

test("an axis that lies at an end and never moves does not hold the stick of the others", () => {
  const r = reader();
  const pedal = standard([0, -1, 0, 0], [], { id: "Pedals", index: 1 });
  expect(r.read([standard([0, 0, 0, 0]), pedal], usual, 0).sticks[1]).toBe(0);
  // Alone it is what it says.
  expect(reader().read([pedal], usual, 0).sticks[1]).toBe(-1);
});

test("what buttons do can be changed: swapped, several to one, or nothing", () => {
  const set = (b: Button[]) => new Set(b);
  const swap = readControls({ buttons: { cross: "circle", circle: "cross" } });
  expect([...remap(set(["cross"]), swap)]).toEqual(["circle"]);
  expect([...remap(set(["cross", "circle"]), swap)].sort()).toEqual(["circle", "cross"]);
  const more = readControls({ buttons: { r2: "cross", l3: null } });
  expect([...remap(set(["r2", "cross", "l3"]), more)]).toEqual(["cross"]);
});

test("SELECT and START are PS only when that is wanted", () => {
  const both = new Set<Button>(["select", "start", "l1"]);
  expect([...remap(both, usual)]).toEqual(["select", "start", "l1"]);
  expect([...remap(both, readControls({ combo: true }))]).toEqual(["l1", "ps"]);
  expect([...remap(new Set<Button>(["start"]), readControls({ combo: true }))]).toEqual(["start"]);
});

test("a D-pad on one axis", () => {
  expect([0, 1, 2, 3, 4, 5, 6, 7].map((at) => hatPlace(hat(at)))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect([HAT_REST, Number.NaN, undefined].map(hatPlace)).toEqual([null, null, null]);
  // Seen at rest once, it is known on a controller that nothing else is known of.
  const r = reader();
  const pad = (at: number) => device([0, 0, 0, 0, 0, 0, 0, 0, 0, at], [], { id: "Hat pad" });
  expect(held(r, pad(HAT_REST))).toEqual([]);
  expect(held(r, pad(hat(1)))).toEqual(["right", "up"]);
  expect(held(r, pad(hat(6)))).toEqual(["left"]);
});

test("in a guessed order a trigger is not the right stick", () => {
  const r = reader();
  const g = device([0, 0, -1, 0, 0, -1], [], { id: "Odd pad" });
  const hold = (from: number, ms: number, g: Device) => {
    let last = 0;
    for (let now = from; now <= from + ms; now += 100) last = r.read([g], usual, now).sticks[2];
    return last;
  };
  // At first it could be a stick that is held.
  expect(hold(0, 500, g)).toBe(-1);
  expect(hold(600, AT_END_MS, g)).toBe(0);
  // A real stick has been let go once: it may be held as long as anyone likes.
  const stick = (v: number) => device([0, 0, v, 0], [], { id: "Real stick" });
  hold(10_000, 200, stick(1));
  hold(10_300, IN_MIDDLE_MS + 100, stick(0));
  expect(hold(10_800, 9000, stick(1))).toBe(1);
  // Nor is the browser's order ever doubted.
  expect(hold(20_000, 9000, standard([0, 0, -1, 0]))).toBe(-1);
});

test("what browsers call a controller", () => {
  const who = { vendor: "2dc8", product: "6006", name: "8BitDo Pro 2" };
  expect(identity("8BitDo Pro 2 (Vendor: 2dc8 Product: 6006)")).toEqual(who);
  expect(identity("8BitDo Pro 2 (STANDARD GAMEPAD Vendor: 2DC8 Product: 6006)")).toEqual(who);
  expect(identity("2dc8-6006-8BitDo Pro 2")).toEqual(who);
  expect(identity("79-6-USB Gamepad")).toEqual({ vendor: "0079", product: "0006", name: "USB Gamepad" });
  expect(identity("Xbox 360 Controller (XInput STANDARD GAMEPAD)")).toBeNull();
  expect(shortName("Xbox 360 Controller (XInput STANDARD GAMEPAD)")).toBe("Xbox 360 Controller");
  expect(shortName("")).toBe("");
});

test("the system", () => {
  expect(systemOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("m");
  expect(systemOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBeNull(); // an iPad
  expect(systemOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("w");
  expect(systemOf("Mozilla/5.0 (X11; Linux x86_64)")).toBe("l");
  expect(systemOf("Mozilla/5.0 (Linux; Android 14; Pixel 8)")).toBeNull();
});

test("the table of known controllers", () => {
  expect(Object.keys(PAD_TABLE).length).toBeGreaterThan(500);
  for (const [key, at] of Object.entries(PAD_TABLE)) {
    expect(key).toMatch(/^[wml][0-9a-f]{8}$/);
    expect(PAD_MAPS[at]).toBeTypeOf("string");
  }
  expect(tableLine("2dc8", "6006", "w")).toBe(tableLine("2dc8", "6006", "m"));
  expect(tableLine("ffff", "0000", "m")).toBeNull();
  // The PS3's own controller is in it.
  expect(tableLine("054c", "0268", "l")).not.toBeNull();
});

test("a known controller plays by the place of its buttons", () => {
  const id = "8BitDo Pro 2 (Vendor: 2dc8 Product: 6006)";
  // Chrome on a Mac: X Y Z, two triggers in the gaps, Rz at 5, the hat at 9.
  const pad = (change: Record<number, number> = {}, pressed: number[] = []) =>
    device(Object.assign([0, 0, 0, -1, -1, 0, 0, 0, 0, HAT_REST], change), pressed, { id });
  // While the D-pad is held one cannot tell where it is.
  expect(known(pad({ 9: hat(0) }), "m")).toBeNull();
  const r = reader("m");
  expect(held(r, pad())).toEqual([]);
  expect(kindOf(pad(), usual, "m")).toBe("known");
  expect(held(r, pad({}, [1]))).toEqual(["cross"]);
  expect(held(r, pad({}, [0]))).toEqual(["circle"]);
  expect(held(r, pad({}, [4, 3]))).toEqual(["square", "triangle"]);
  expect(held(r, pad({ 4: 1 }))).toEqual(["l2"]);
  expect(held(r, pad({ 3: 1, 9: hat(3) }))).toEqual(["down", "r2", "right"]);
  expect(r.read([pad({ 2: -1, 5: 0 })], usual, 0).sticks).toEqual([0, 0, -1, 0]);
  // Not on a phone, nor when the browser did it already.
  expect(known(pad(), null)).toBeNull();
  expect(known({ ...pad(), mapping: "standard" }, "m")).toBeNull();
});

test("what its owner set comes first", () => {
  const c = readControls({ pads: { "Good pad": { profile: { buttons: [["triangle", { b: 0 }]], sticks: [null, null, { a: 0, inv: true }, null] } } } });
  const all = reader().read([standard([1, 0, 0, 0], [0, 1])], c, 0);
  expect([...all.held]).toEqual(["triangle"]);
  expect(all.sticks.map((v) => v + 0)).toEqual([0, 0, -1, 0]);
  expect(kindOf(standard([]), c, "m")).toBe("saved");
  expect(kindOf(device([0, 0]), c, "m")).toBe("guess");
});
