/** Controllers that a browser gives in their own order: padTable.ts says what is where. From PS5Upload.
 *
 *  By place, not by letter: on a controller with Nintendo's letters the lower button is ✕, whatever is printed on it. */
import { PAD_MAPS, PAD_TABLE } from "./padTable";
import { type Axis, type Device, HAT, type Profile, restsAsHat, type Source, STANDARD_ORDER } from "./profiles";

/** Maker, product (USB numbers, four digits each) and name out of what the browser calls it; null without numbers.
 *  Chrome and Edge: "8BitDo Pro 2 (Vendor: 2dc8 Product: 6006)". Firefox and Safari: "2dc8-6006-8BitDo Pro 2", at
 *  times without the zeros in front. */
export function identity(id: string): { vendor: string; product: string; name: string } | null {
  const four = (s: string) => s.toLowerCase().padStart(4, "0");
  const chrome = /^(.*?)\s*\((?:[^()]*?\s)?Vendor:\s*([0-9a-f]{1,4})\s+Product:\s*([0-9a-f]{1,4})\s*\)\s*$/i.exec(id);
  if (chrome) return { vendor: four(chrome[2]!), product: four(chrome[3]!), name: chrome[1]!.trim() };
  const other = /^([0-9a-f]{1,4})-([0-9a-f]{1,4})-(.*)$/i.exec(id.trim());
  if (other) return { vendor: four(other[1]!), product: four(other[2]!), name: other[3]!.trim() };
  return null;
}

export function shortName(id: string): string {
  return (identity(id)?.name ?? id.replace(/\s*\((?:XInput\s*)?STANDARD GAMEPAD\)\s*$/i, "").trim()) || id;
}

/** Windows, macOS or Linux; null on phones and tablets, whose browsers bring every controller into order themselves. */
export type System = "w" | "m" | "l";
export function systemOf(agent: string, touchPoints = 0): System | null {
  if (/Android|iPhone|iPad|iPod/i.test(agent)) return null;
  // An iPad says it is a Mac.
  if (/Macintosh|Mac OS X/i.test(agent)) return touchPoints > 1 ? null : "m";
  if (/Windows/i.test(agent)) return "w";
  return /Linux|CrOS|X11/i.test(agent) ? "l" : null;
}

/** The table's line. Browsers read a controller on Windows as they do on macOS, so that line comes first there. */
export function tableLine(vendor: string, product: string, system: System): string | null {
  for (const s of system === "l" ? "l" : "mw") {
    const at = PAD_TABLE[`${s}${vendor}${product}`];
    if (at !== undefined) return PAD_MAPS[at] ?? null;
  }
  return null;
}

/** The table's lines name eighteen buttons (the last is a touchpad, which the PS3 has none of) and four axes. */
const AXES_AT = 18;

interface Places {
  /** The hat's axis, or -1. */
  hat: number;
  /** The first of two axes that the hat is on Linux, or -1. */
  hatPair: number;
  /** From the table's number of an axis to the browser's. */
  axis: (n: number) => number;
}

/** The table counts axes one after the other. Chrome on Windows and macOS puts each at the number of its kind instead
 *  (X 0, Y 1, Z 2, Rx 3, Ry 4, Rz 5, the hat 9) and fills the gaps with others, such as a trigger's. Where the hat
 *  rests, or how many axes there are, tells which it is. Null: not to be told while the hat is held. */
function places(g: Device, line: string[], system: System): Places | null {
  const count = Math.max(0, ...line.map((s) => Number(/a(\d+)/.exec(s)?.[1] ?? -1) + 1));
  const usesHat = line.some((s) => s.startsWith("h"));
  const hat = g.axes.findIndex(restsAsHat);
  const same = (n: number) => n;
  if (usesHat && hat < 0) {
    return system === "l" && g.axes.length >= count + 2 ? { hat: -1, hatPair: count, axis: same } : null;
  }
  const gaps = usesHat ? hat > count : system !== "l" && g.axes.length >= count + 2;
  if (!gaps) return { hat, hatPair: -1, axis: same };
  if (count <= 4) return { hat, hatPair: -1, axis: (n) => [0, 1, 2, 5][n] ?? n };
  // Six with the right stick on 2 and 3 and the triggers after it: those came from "accelerator" and "brake", and
  // are where Rx and Ry would be. Any other six are X Y Z Rx Ry Rz, in the same places either way.
  const bare = (i: number) => line[i]?.replace("~", "");
  const swapped = count === 6 && bare(AXES_AT + 2) === "a2" && bare(AXES_AT + 3) === "a3" && [6, 7].every((i) => /^a[45]$/.test(bare(i) ?? ""));
  return { hat, hatPair: -1, axis: swapped ? (n) => [0, 1, 2, 5, 3, 4][n] ?? n : same };
}

const HAT_BITS: Record<string, number> = { 1: HAT.up, 2: HAT.right, 4: HAT.down, 8: HAT.left };

function source(s: string, p: Places): Source | null {
  const button = /^b(\d+)$/.exec(s);
  if (button) return { b: Number(button[1]) };
  const axis = /^([+-]?)a(\d+)(~?)$/.exec(s);
  if (axis) {
    const a = p.axis(Number(axis[2]));
    if (axis[1]) return { a, d: axis[1] === "+" ? 1 : -1 };
    // A trigger: it rests at one end.
    return axis[3] ? { a, d: -1, rest: 1 } : { a, d: 1, rest: -1 };
  }
  const at = HAT_BITS[/^h0\.(\d)$/.exec(s)?.[1] ?? ""];
  if (at === undefined) return null;
  if (p.hat >= 0) return { h: p.hat, at };
  if (p.hatPair < 0) return null;
  const upright = at === HAT.up || at === HAT.down;
  return { a: p.hatPair + (upright ? 1 : 0), d: at === HAT.up || at === HAT.left ? -1 : 1 };
}

function axis(s: string, p: Places): Axis | null {
  const plain = /^a(\d+)(~?)$/.exec(s);
  if (plain) return { a: p.axis(Number(plain[1])), ...(plain[2] && { inv: true }) };
  if (s !== "hx" && s !== "hy") return null;
  if (p.hat >= 0) return { a: p.hat, hat: s === "hx" ? "x" : "y" };
  return p.hatPair < 0 ? null : { a: p.hatPair + (s === "hy" ? 1 : 0) };
}

/** Its order does not change while it is connected. */
const found = new Map<string, Profile | null>();

/** Null for a controller that is in order already, or that the table does not have. */
export function known(g: Device, system: System | null): Profile | null {
  if (g.mapping === "standard" || !system) return null;
  const key = `${system}|${g.id}|${g.axes.length}`;
  const before = found.get(key);
  if (before !== undefined) return before;
  const who = identity(g.id);
  const line = who && tableLine(who.vendor, who.product, system)?.split(",");
  if (!line) {
    found.set(key, null);
    return null;
  }
  const p = places(g, line, system);
  if (!p) return null;
  const at = (n: number) => axis(line[AXES_AT + n] ?? "", p);
  const profile: Profile = {
    buttons: STANDARD_ORDER.flatMap((button, i) => {
      const s = source(line[i] ?? "", p);
      return s ? [[button, s] as [typeof button, Source]] : [];
    }),
    sticks: [at(0), at(1), at(2), at(3)],
  };
  found.set(key, profile);
  return profile;
}
