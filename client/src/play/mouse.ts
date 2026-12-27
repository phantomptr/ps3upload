/** The mouse as the right stick: the faster it moves, the further the stick. From PS5Upload. */
import type { Button, Pad } from "../pad";
import type { Controls } from "./settings";

/** This much of it at once is all the way. */
const FULL = 40;
/** How fast the stick comes back when the mouse stops. */
const FADE_MS = 60;
const MOST = 8;

export class Mouse {
  private speed: [number, number] = [0, 0];
  private at = 0;
  private readonly held = new Set<number>();

  move(dx: number, dy: number) {
    this.speed[0] += dx;
    this.speed[1] += dy;
  }
  /** `button` as the browser counts: 0 is the left one, 2 the right one. */
  press(button: number, down: boolean) {
    if (down) this.held.add(button);
    else this.held.delete(button);
  }
  stop() {
    this.speed = [0, 0];
    this.held.clear();
  }

  read({ speed, invert, left, right }: Controls["mouse"], now: number): Pad {
    const fade = Math.exp(-Math.max(0, now - this.at) / FADE_MS);
    this.at = now;
    // A wild throw must not hold the stick over long after it.
    this.speed = this.speed.map((v) => Math.max(-MOST * FULL, Math.min(MOST * FULL, v)) * fade) as [number, number];
    const to = (v: number) => {
      const x = Math.max(-1, Math.min(1, (v * speed) / FULL));
      return Math.abs(x) < 0.02 ? 0 : x;
    };
    const [x, y] = [to(this.speed[0]), to(this.speed[1])];
    const held = ([[0, left], [2, right]] as const).flatMap(([n, b]): Button[] => (b && this.held.has(n) ? [b] : []));
    return { held: new Set(held), sticks: [0, 0, x, invert ? -y || 0 : y] };
  }
}
