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

/** Every button, in the order that lists show them. */
export const BUTTONS: readonly Button[] = [
  "cross", "circle", "square", "triangle", "up", "down", "left", "right",
  "l1", "r1", "l2", "r2", "l3", "r3", "select", "start", "ps",
];
export const isButton = (v: unknown): v is Button => typeof v === "string" && Object.hasOwn(BITS, v);

/** From -1 to 1, right and down being more. */
export type Sticks = [lx: number, ly: number, rx: number, ry: number];

/** What one or all of the keyboard, controllers, fingers and the mouse hold now. */
export interface Pad {
  held: Set<Button>;
  sticks: Sticks;
}
export const noPad = (): Pad => ({ held: new Set(), sticks: [0, 0, 0, 0] });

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

/** The keys of the D-pad under a finger that is this far off its middle: one, or two in a corner. Nearer than
 *  `still` it is none. So a thumb can roll from one to the next. */
export function dpadAt(dx: number, dy: number, still: number): Button[] {
  if (Math.hypot(dx, dy) < still) return [];
  // Eight equal parts, the first one round "right".
  const part = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
  return ([["right"], ["right", "down"], ["down"], ["down", "left"], ["left"], ["left", "up"], ["up"], ["up", "right"]] as Button[][])[part]!;
}

/** A quick tap and a touch right after it: that touch presses the stick in (L3, R3) while it lasts. */
export function isDoubleTap(down: number, up: number, now: number): boolean {
  return up >= down && up - down <= 250 && now - up <= 300;
}

/** All of them as one: a button is down when any holds it, and a stick goes as far as the furthest push. */
export function merge(pads: readonly Pad[]): Pad {
  const all = noPad();
  for (const { held, sticks } of pads) {
    for (const b of held) all.held.add(b);
    sticks.forEach((v, i) => {
      if (Math.abs(v) > Math.abs(all.sticks[i]!)) all.sticks[i] = v;
    });
  }
  return all;
}

/** The other way round: what a phone sends (engine: phone.rs). */
export function padFrom(state: Uint8Array): Pad {
  const held = new Set(BUTTONS.filter((b) => isPressed(state, b)));
  return { held, sticks: [3, 4, 5, 6].map((i) => Math.max(-1, Math.min(1, (state[i]! - 128) / 127))) as Sticks };
}

export function padState({ held, sticks }: Pad): Uint8Array<ArrayBuffer> {
  const s = new Uint8Array(7);
  for (const b of held) {
    const [byte, bit] = BITS[b];
    s[byte]! |= bit;
  }
  sticks.forEach((v, i) => (s[3 + i] = Math.max(0, Math.min(255, Math.round(128 + v * 128)))));
  return s;
}
