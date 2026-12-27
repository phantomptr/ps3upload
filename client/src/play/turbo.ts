/** Rapid fire: a held button is let go and pressed again, over and over. */
import type { Button } from "../pad";

/** How long each state lasts on its way to the PS3 (engine: play.rs, LASTS). What comes sooner waits there. */
export const LASTS_MS = 48;
/** Pictures come at 60 a second, and never quite: a little too early is on time. */
const EARLY_MS = 3;

export class Turbo {
  private held = new Set<Button>();
  private off = false;
  private since = 0;
  /** When everything that was sent has had its time. */
  private free = 0;

  /** `held` without the buttons that are up at this moment. A new press always goes down at once. */
  apply(held: ReadonlySet<Button>, turbo: readonly Button[], rate: number, now: number): ReadonlySet<Button> {
    const mine = new Set(turbo.filter((b) => held.has(b)));
    if ([...mine].some((b) => !this.held.has(b))) {
      this.off = false;
      this.since = now;
    } else if (mine.size && now >= Math.max(this.since + 500 / rate, this.free) - EARLY_MS) {
      this.off = !this.off;
      this.since = now;
    }
    this.held = mine;
    return this.off && mine.size ? new Set([...held].filter((b) => !mine.has(b))) : held;
  }

  /** Other buttons were pressed or let go: rapid fire waits for them, or they would come later and later. */
  sent(now: number) {
    this.free = Math.max(this.free, now) + LASTS_MS;
  }

  stop() {
    this.held.clear();
    this.free = 0;
  }
}
