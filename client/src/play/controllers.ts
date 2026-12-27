/** All controllers that are connected, read as one. From PS5Upload. */
import { type Button, merge, noPad, type Pad, type Sticks } from "../pad";
import { known, type System, systemOf } from "./known";
import { axisOf, type Axis, type Device, guess, isGuess, pressedBy, type Profile, STANDARD } from "./profiles";
import { type Controls, USUAL_DEAD } from "./settings";

export type Kind = "saved" | "standard" | "known" | "guess";

/** What it is without what its owner set. */
export function usualProfile(g: Device, system: System | null): Profile {
  return g.mapping === "standard" ? STANDARD : (known(g, system) ?? guess(g));
}
export function kindOf(g: Device, c: Controls, system: System | null): Kind {
  if (c.pads[g.id]?.profile) return "saved";
  if (g.mapping === "standard") return "standard";
  return known(g, system) ? "known" : "guess";
}

/** The browser's list has holes, and may keep one that is gone. */
export const devices = (): Device[] =>
  (globalThis.navigator?.getGamepads?.() ?? []).filter((g): g is Gamepad => !!g?.connected);
export const thisSystem = () => systemOf(navigator.userAgent, navigator.maxTouchPoints);

/** A round dead zone: nothing in it, and outside of it the rest of the way is all of the way. */
export function deadZone(x: number, y: number, zone: number): [number, number] {
  const far = Math.hypot(x, y);
  if (far <= zone || far === 0) return [0, 0];
  const k = (far - zone) / (1 - zone) / far;
  return [x * k, y * k];
}

/** What a controller's buttons do after they were changed in the settings. */
export function remap(held: ReadonlySet<Button>, { buttons, combo }: Pick<Controls, "buttons" | "combo">): Set<Button> {
  const out = new Set<Button>();
  for (const b of held) {
    const to = buttons[b];
    if (to !== null) out.add(to ?? b);
  }
  if (combo && out.has("select") && out.has("start")) {
    out.delete("select");
    out.delete("start");
    out.add("ps");
  }
  return out;
}

/** This far out is an end; nearer than MIDDLE is let go. */
const END = 0.98;
const MIDDLE = 0.3;
export const AT_END_MS = 2000;
export const IN_MIDDLE_MS = 300;
/** Not looked at for longer: what it did before says nothing. */
const GAP_MS = 500;
const MOVED = 0.1;

interface Seen {
  at: number;
  least: number;
  most: number;
  endSince: number | null;
  middleSince: number | null;
  away: boolean;
  /** It came back to the middle by itself once. */
  stick: boolean;
  /** It rests at an end, so it is a trigger. */
  trigger: boolean;
}

/** Axes that are no sticks. In a guessed order a trigger, which rests at an end, may be where the right stick should
 *  be, and the camera would turn for ever. And of several controllers one may have an axis that lies at an end and
 *  is never moved: the others could not bring the stick back. */
class Axes {
  private readonly seen = new Map<string, Seen>();

  read(key: string, v: number, guessed: boolean, several: boolean, now: number): number {
    let s = this.seen.get(key);
    if (!s) {
      s = { at: now, least: v, most: v, endSince: null, middleSince: null, away: false, stick: false, trigger: false };
      this.seen.set(key, s);
    }
    if (now - s.at > GAP_MS) s.endSince = s.middleSince = null;
    s.at = now;
    s.least = Math.min(s.least, v);
    s.most = Math.max(s.most, v);
    if (guessed) this.judge(s, Math.abs(v), now);
    return (guessed && s.trigger) || (several && s.most - s.least <= MOVED) ? 0 : v;
  }

  private judge(s: Seen, far: number, now: number) {
    if (far >= END) {
      s.away = true;
      s.middleSince = null;
      s.endSince ??= now;
      if (!s.stick && now - s.endSince >= AT_END_MS) s.trigger = true;
      return;
    }
    s.endSince = null;
    if (far >= MIDDLE) {
      s.away = true;
      s.middleSince = null;
    } else if (s.away) {
      s.middleSince ??= now;
      if (now - s.middleSince < IN_MIDDLE_MS) return;
      // Taken for a trigger until now: it gets another chance.
      if (s.trigger) s.trigger = false;
      else s.stick = true;
      s.away = false;
      s.middleSince = null;
    }
  }
}

export const padKey = (g: { index: number; id: string }) => `${g.index} ${g.id}`;

export class Controllers {
  private readonly axes = new Axes();
  private readonly pressing = new Set<string>();
  /** The one on which a button was pressed last, by its place in the browser's list and its name. All of them play. */
  latest: string | null = null;

  constructor(private readonly system: () => System | null = thisSystem) {}

  profile(g: Device, c: Controls): Profile {
    return c.pads[g.id]?.profile ?? usualProfile(g, this.system());
  }

  read(all: readonly Device[], c: Controls, now: number): Pad {
    if (!all.length) return noPad();
    const one = merge(all.map((g) => this.one(g, c, all.length > 1, now)));
    return { held: remap(one.held, c), sticks: one.sticks };
  }

  private one(g: Device, c: Controls, several: boolean, now: number): Pad {
    const profile = this.profile(g, c);
    const { buttons, sticks } = profile;
    const guessed = isGuess(profile);
    const at = (i: number) => {
      const axis: Axis | null = sticks[i]!;
      if (!axis) return 0;
      const v = axisOf(g, axis);
      // Only the right stick is at a doubtful place.
      return axis.hat ? v : this.axes.read(`${padKey(g)} ${axis.a}`, v, guessed && i > 1, several, now);
    };
    const [left, right] = c.pads[g.id]?.dead ?? [USUAL_DEAD, USUAL_DEAD];
    const held = new Set(buttons.filter(([, from]) => pressedBy(g, from) > 0.5).map(([b]) => b));
    const key = padKey(g);
    if (!held.size) this.pressing.delete(key);
    else if (!this.pressing.has(key)) {
      this.pressing.add(key);
      this.latest = key;
    }
    return {
      held,
      // Pushed into a corner a stick may say a little more than all the way.
      sticks: [...deadZone(at(0), at(1), left), ...deadZone(at(2), at(3), right)].map((v) => Math.max(-1, Math.min(1, v))) as Sticks,
    };
  }

  /** How far each stick is out, 0 to 1, before its dead zone. */
  reach(g: Device, c: Controls): [left: number, right: number] {
    const { sticks } = this.profile(g, c);
    const at = (i: number) => (sticks[i] ? axisOf(g, sticks[i]) : 0);
    return [Math.min(1, Math.hypot(at(0), at(1))), Math.min(1, Math.hypot(at(2), at(3)))];
  }
}
