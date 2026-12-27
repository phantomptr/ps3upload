/** Where on a controller each button and stick of the PS3 is. Most come in the browser's standard order; for the
 *  others there is a table (known.ts), what somebody set (learn.ts), or a guess. From PS5Upload. */
import type { Button } from "../pad";

/** A button by its number; half an axis (`d`: the way it moves; `rest`: a trigger rests at an end); or one place of a
 *  D-pad that is a single axis, a hat. */
export type Source = { b: number } | { a: number; d: 1 | -1; rest?: number } | { h: number; at: number };

/** `hat`: the D-pad of a Joy-Con held sideways is its stick. */
export interface Axis {
  a: number;
  inv?: boolean;
  hat?: "x" | "y";
}

export interface Profile {
  /** Several may press the same button. */
  buttons: [Button, Source][];
  sticks: [lx: Axis | null, ly: Axis | null, rx: Axis | null, ry: Axis | null];
}

/** The parts of the browser's Gamepad that count here. */
export interface Device {
  id: string;
  index: number;
  connected: boolean;
  mapping: string;
  buttons: readonly { pressed: boolean; value: number }[];
  axes: readonly number[];
}

/** The order of a browser's standard controller. */
export const STANDARD_ORDER: readonly Button[] = [
  "cross", "circle", "square", "triangle", "l1", "r1", "l2", "r2", "select", "start", "l3", "r3",
  "up", "down", "left", "right", "ps",
];
export const STANDARD: Profile = {
  buttons: STANDARD_ORDER.map((button, b) => [button, { b }]),
  sticks: [{ a: 0 }, { a: 1 }, { a: 2 }, { a: 3 }],
};

export const HAT = { up: 0, right: 2, down: 4, left: 6 } as const;

/** Which of its eight places a hat is at: clockwise from up, in sevenths from -1. At rest it reads 9/7: null. */
export function hatPlace(v: number | undefined): number | null {
  if (v === undefined || !(Math.abs(v) <= 1.01)) return null;
  return Math.round((v + 1) * 3.5) % 8;
}
/** Only a hat at rest reads outside of -1 to 1. */
export const restsAsHat = (v: number) => Math.abs(v) > 1.05;

/** How far something is pressed, 0 to 1. */
export function pressedBy(g: Device, s: Source): number {
  if ("b" in s) {
    const b = g.buttons[s.b];
    return b ? Math.max(b.pressed ? 1 : 0, b.value) : 0;
  }
  if ("h" in s) {
    const at = hatPlace(g.axes[s.h]);
    // Between two of them it is both.
    return at !== null && [0, 1, 7].includes((at - s.at + 8) % 8) ? 1 : 0;
  }
  const v = g.axes[s.a];
  if (v === undefined) return 0;
  const rest = s.rest ?? 0;
  return Math.min(1, Math.max(0, (v - rest) / (s.d - rest)));
}

const HAT_X = [0, 1, 1, 1, 0, -1, -1, -1];
const HAT_Y = [-1, -1, 0, 1, 1, 1, 0, -1];

export function axisOf(g: Device, { a, inv, hat }: Axis): number {
  const v = g.axes[a] ?? 0;
  if (hat) return (hat === "x" ? HAT_X : HAT_Y)[hatPlace(v) ?? -1] ?? 0;
  return Number.isFinite(v) ? (inv ? -v : v) : 0;
}

/** The hats seen so far, by the controller's name: while it is pressed one cannot tell. */
const hats = new Map<string, Profile>();
/** For a controller that nothing knows: the standard order, as most have it, and its hat if it has one. */
const GUESS: Profile = { ...STANDARD };
const guesses = new WeakSet([GUESS]);

export function guess(g: Device): Profile {
  const seen = hats.get(g.id);
  if (seen) return seen;
  const h = g.axes.findIndex(restsAsHat);
  if (h < 0) return GUESS;
  const profile: Profile = {
    buttons: [...STANDARD.buttons, ...(["up", "right", "down", "left"] as const).map((b): [Button, Source] => [b, { h, at: HAT[b] }])],
    sticks: STANDARD.sticks,
  };
  guesses.add(profile);
  hats.set(g.id, profile);
  return profile;
}
export const isGuess = (p: Profile) => guesses.has(p);
