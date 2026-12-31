/** One key that presses several buttons, one after the other. */
import type { Button } from "../pad";
import { LASTS_MS } from "./turbo";

export interface Macro {
  /** The key that starts it (`KeyboardEvent.code`). */
  code: string;
  steps: readonly Button[];
  /** From one press to the next. */
  ms: number;
}
/** Each press and each letting go lasts 48 ms on its way to the PS3 (engine: play.rs). */
export const MACRO = { least: 2 * LASTS_MS + 4, usual: 150, most: 1000, steps: 30, all: 12 };

export class Macros {
  private now: { macro: Macro; since: number } | null = null;

  start(macro: Macro, now: number) {
    this.now = { macro, since: now };
  }
  stop() {
    this.now = null;
  }
  get running() {
    return this.now !== null;
  }
  /** The button that it holds at this moment. The same one twice is let go in between. */
  held(now: number): Button | null {
    if (!this.now) return null;
    const { macro, since } = this.now;
    const step = Math.floor((now - since) / macro.ms);
    if (step >= macro.steps.length) {
      this.now = null;
      return null;
    }
    return now - since - step * macro.ms < macro.ms / 2 ? macro.steps[step]! : null;
  }
}
