/** Setting up a controller that nothing knows: its owner presses one button after the other. From PS5Upload. */
import { type Button, BUTTONS } from "../pad";
import { type Axis, type Device, hatPlace, type Profile, restsAsHat, type Source } from "./profiles";

/** One look at a controller. */
export interface Look {
  buttons: number[];
  axes: number[];
}
export const lookAt = (g: Device): Look => ({ buttons: g.buttons.map((b) => Math.max(b.pressed ? 1 : 0, b.value)), axes: [...g.axes] });

/** Which button, or half of an axis, is pressed that was not at `rest`. A stick that is touched on the way does not count. */
export function pressOf(rest: Look, now: Look): Source | null {
  const by = now.buttons.map((v, i) => (v > 0.5 ? v - (rest.buttons[i] ?? 0) : 0));
  const most = Math.max(0, ...by);
  if (most > 0.5) return { b: by.indexOf(most) };
  // A hat is one axis with a value for every direction; as half an axis, three of them would be the same.
  for (const [h, v] of now.axes.entries()) {
    const at = restsAsHat(rest.axes[h] ?? 0) ? hatPlace(v) : null;
    if (at !== null) return { h, at };
  }
  const pushed = pushOf(rest, now);
  if (!pushed) return null;
  const from = rest.axes[pushed.a] ?? 0;
  // A trigger rests at an end; how far it is pulled counts from there.
  return { a: pushed.a, d: pushed.inv ? -1 : 1, ...(Math.abs(from) > 0.5 && { rest: from }) };
}

/** The axis that was pushed furthest, "to the right" or "down". */
export function pushOf(rest: Look, now: Look): Axis | null {
  const by = now.axes.map((v, i) => (restsAsHat(rest.axes[i] ?? 0) ? 0 : v - (rest.axes[i] ?? 0)));
  const most = Math.max(0, ...by.map(Math.abs));
  if (most < 0.6) return null;
  const a = by.findIndex((v) => Math.abs(v) === most);
  return by[a]! > 0 ? { a } : { a, inv: true };
}

const atRest = (rest: Look, now: Look) =>
  now.buttons.every((v, i) => Math.abs(v - (rest.buttons[i] ?? 0)) < 0.3) && now.axes.every((v, i) => Math.abs(v - (rest.axes[i] ?? 0)) < 0.3);

/** A button, or a stick's axis by its number (0 to 3). */
export type Step = Button | 0 | 1 | 2 | 3;
export const STEPS: readonly Step[] = [...BUTTONS, 0, 1, 2, 3];

const same = (a: Source, b: Source) => JSON.stringify(a) === JSON.stringify(b);

/** Asks for one after the other. Each time everything has to be let go first. */
export class Learner {
  step = 0;
  private rest: Look | null = null;
  private waiting = false;
  private readonly got = new Map<Step, Source | Axis>();

  get done() {
    return this.step >= STEPS.length;
  }

  /** One look at the controller, many times a second. True when it answered a step. */
  feed(now: Look): boolean {
    const step = STEPS[this.step];
    if (step === undefined) return false;
    if (!this.rest) {
      this.rest = now;
      return false;
    }
    if (this.waiting) {
      this.waiting = !atRest(this.rest, now);
      return false;
    }
    const got = typeof step === "number" ? pushOf(this.rest, now) : pressOf(this.rest, now);
    if (!got) return false;
    this.got.set(step, got);
    this.go(1);
    return true;
  }

  /** Forward: that button stays as it was. Back: it is asked again. */
  go(by: 1 | -1) {
    this.waiting = true;
    this.step = Math.max(0, this.step + by);
    if (by < 0) this.got.delete(STEPS[this.step]!);
  }

  /** What was skipped is as in `before`, unless that button does something else now. */
  profile(before: Profile): Profile {
    const buttons = [...this.got].filter((e): e is [Button, Source] => typeof e[0] === "string");
    const sticks = before.sticks.map((axis, i) => (this.got.get(i as Step) as Axis | undefined) ?? axis) as Profile["sticks"];
    const kept = before.buttons.filter(([b, s]) => !this.got.has(b) && !buttons.some(([, taken]) => same(taken, s)));
    return { buttons: [...buttons, ...kept], sticks };
  }
}

/** One more button of the controller, a paddle on its back for example, presses `button`, and only that. */
export function withExtra(p: Profile, button: Button, from: Source): Profile {
  return { ...p, buttons: [...p.buttons.filter(([, s]) => !same(s, from)), [button, from]] };
}
