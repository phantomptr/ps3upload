/** How large the on-screen controller is drawn, and where, in the room there is. */
import type { Controls } from "./settings";

export type Layout = "over" | "under";

/** The space each layout is drawn for: a phone held sideways, and what is left under the picture upright. */
const DRAWN_FOR = { over: [844, 390], under: [390, 480] } as const;
const SCALE: Record<Controls["screen"]["size"], number> = { s: 0.85, m: 1, l: 1.15 };
const LEAST = 0.6;

export function fit(width: number, height: number, layout: Layout): number {
  if (!(width > 0) || !(height > 0)) return 1;
  const [w, h] = DRAWN_FOR[layout];
  return Math.round(Math.min(1.4, Math.max(0.7, Math.min(width / w, height / h))) * 1000) / 1000;
}

/** `bottom`: what is kept free under it, for a phone's home bar. */
function fits(k: number, width: number, height: number, layout: Layout, bottom: number, short: boolean): boolean {
  if (layout === "over") {
    // Shoulders above the D-pad, which has its middle at 58 %; D-pad and stick beside each other, PS in the middle.
    return 10 + 112 * k + 78 * k <= 0.58 * height && 2 * (12 + 292 * k) + Math.max(96 * k, 88) <= width;
  }
  const rows = 8 + Math.max(104 * k, 90) + 156 * k + 124 * k + bottom;
  if (short) return rows <= height && 2 * (20 + Math.max(80 * k, 44) + 124 * k) + 8 <= width;
  return rows + Math.max(52 * k, 44) <= height;
}

/** As large as wanted, or as large as nothing covers anything else. `short`: too little room under the picture for a
 *  row of sticks above SELECT and START, so they are beside them. */
export function roomFor(width: number, height: number, layout: Layout, size: Controls["screen"]["size"], bottom = 12): { k: number; short: boolean } {
  const wanted = Math.round(fit(width, height, layout) * SCALE[size] * 1000) / 1000;
  if (!(width > 0) || !(height > 0)) return { k: wanted, short: false };
  for (let k = wanted; k >= LEAST; k = Math.round((k - 0.01) * 1000) / 1000) {
    if (fits(k, width, height, layout, bottom, false)) return { k, short: false };
    if (layout === "under" && fits(k, width, height, layout, bottom, true)) return { k, short: true };
  }
  return { k: LEAST, short: false };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** A part that is `home` and shall be moved by this much stays in the room, whatever the window is now. */
export function keepInside(home: Box | undefined, width: number, height: number, [x, y]: readonly [number, number]): [number, number] {
  if (!home) return [x, y];
  const within = (by: number, at: number, size: number, room: number) => Math.max(-at, Math.min(Math.max(-at, room - size - at), by));
  return [within(x, home.x, home.w, width), within(y, home.y, home.h, height)];
}
