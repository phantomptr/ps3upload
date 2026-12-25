/** A controller's state as the engine takes it: two bytes of buttons, the PS button, then the sticks. */

export type Button =
  | "select" | "l3" | "r3" | "start" | "up" | "right" | "down" | "left"
  | "l2" | "r2" | "l1" | "r1" | "triangle" | "circle" | "cross" | "square" | "ps";

/** Which byte, which bit: the PS3's own numbers. */
const BITS: Record<Button, [number, number]> = {
  select: [0, 0x01], l3: [0, 0x02], r3: [0, 0x04], start: [0, 0x08],
  up: [0, 0x10], right: [0, 0x20], down: [0, 0x40], left: [0, 0x80],
  l2: [1, 0x01], r2: [1, 0x02], l1: [1, 0x04], r1: [1, 0x08],
  triangle: [1, 0x10], circle: [1, 0x20], cross: [1, 0x40], square: [1, 0x80],
  ps: [2, 0x01],
};

/** By place on the keyboard, so it is the same on every layout. */
export const KEYS: Record<string, Button> = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Enter: "cross", KeyX: "cross", Escape: "circle", Backspace: "circle",
  KeyZ: "square", KeyS: "triangle", KeyQ: "l1", KeyE: "r1", Digit1: "l2", Digit3: "r2",
  Space: "start", Tab: "select", KeyP: "ps",
};

/** The order of a browser's standard controller. */
const STANDARD: Button[] = [
  "cross", "circle", "square", "triangle", "l1", "r1", "l2", "r2", "select", "start", "l3", "r3",
  "up", "down", "left", "right", "ps",
];

export interface Gamepadish {
  buttons: readonly { pressed: boolean }[];
  axes: readonly number[];
}

const DEAD = 0.12;
const stick = (v: number | undefined) =>
  !v || Math.abs(v) < DEAD ? 128 : Math.max(0, Math.min(255, Math.round(128 + v * 128)));

/** What fingers or the mouse do on the drawn controller. The sticks go from -1 to 1. */
export interface Touch {
  held: Set<Button>;
  sticks: [lx: number, ly: number, rx: number, ry: number];
}
export const noTouch = (): Touch => ({ held: new Set(), sticks: [0, 0, 0, 0] });

/** Nothing pressed, sticks in the middle. */
export const REST = Uint8Array.of(0, 0, 0, 128, 128, 128, 128);

export function isPressed(state: Uint8Array, button: Button): boolean {
  const [byte, bit] = BITS[button];
  return (state[byte]! & bit) !== 0;
}

/** A finger off the middle of a stick, as -1 to 1; `reach` is how far counts as all the way. */
export function stickAt(dx: number, dy: number, reach: number): [number, number] {
  const far = Math.hypot(dx, dy);
  const k = 1 / Math.max(reach, far);
  return [dx * k, dy * k];
}

/** A quick tap and a touch right after it: that touch presses the stick in (L3, R3) while it lasts. */
export function isDoubleTap(down: number, up: number, now: number): boolean {
  return up >= down && up - down <= 250 && now - up <= 300;
}

export function padState(
  pressed: Iterable<Button>,
  pad: Gamepadish | null,
  sticks: readonly number[] = [],
): Uint8Array<ArrayBuffer> {
  const s = new Uint8Array(7);
  const press = (b: Button) => {
    const [byte, bit] = BITS[b];
    s[byte]! |= bit;
  };
  for (const b of pressed) press(b);
  pad?.buttons.forEach((b, i) => {
    const button = STANDARD[i];
    if (b.pressed && button) press(button);
  });
  for (let i = 0; i < 4; i++) s[3 + i] = stick(sticks[i] || pad?.axes[i]);
  return s;
}
