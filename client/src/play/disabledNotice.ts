/** The English "PlayStation™Network: Disabled" overlay seen on BLES01976.
 * Mean brightness of 4x7 blocks at the beginning and end of its heading.
 * Nothing is recorded. Different layouts and other prompts stay manual. */
const heading = [
  [55, 130, 61, 8, 8, 80, 79, 74, 32, 41, 31, 30, 99, 39, 69, 34],
  [52, 115, 42, 5, 9, 75, 37, 57, 68, 94, 75, 48, 60, 74, 69, 72],
];
const disabled = [
  [86, 73, 52, 43, 31, 48, 47, 73, 46, 62, 46, 30, 72, 34],
  [81, 70, 59, 64, 65, 89, 91, 66, 72, 85, 82, 70, 64, 29],
];

export function disabledNotice(pixels: Uint8ClampedArray, width: number, height: number) {
  if (width !== 720 || height !== 480 || pixels.length !== width * height * 4) return false;
  const light = (x: number, y: number) => pixels[4 * (y * width + x) + 1]!;
  // Both thin rules of the dark overlay must be present.
  for (const y of [88, 390]) {
    let hits = 0;
    for (let x = 16; x < width; x += 32) {
      const line = light(x, y);
      if (line < 135 && line - light(x, y - 3) > 10 && line - light(x, y + 4) > 10) hits++;
    }
    if (hits < 17) return false;
  }
  function matches(left: number, blocks: number[][]) {
    return blocks.every((row, r) => {
      // The menu behind the overlay varies in brightness as the game fades in.
      const deltas: number[] = [];
      for (const [i, reference] of row.entries()) {
        let sum = 0;
        for (let y = 0; y < 7; y++) {
          for (let x = 0; x < 4; x++) sum += light(left + i * 4 + x, 69 + r * 7 + y);
        }
        deltas.push(sum / 28 - reference);
      }
      const bias = deltas.reduce((a, b) => a + b, 0) / row.length;
      return Math.abs(bias) < 28 && deltas.every((d) => Math.abs(d - bias) < 22)
        && deltas.reduce((error, d) => error + Math.abs(d - bias), 0) / row.length < 9;
    });
  }
  return matches(64, heading) && matches(228, disabled);
}

/** One press after several consecutive matching frames. Never press on a timer. */
export class NoticeDismissal {
  private since: number | null = null;
  private done = false;
  check(now: number, matches: boolean) {
    if (this.done) return false;
    if (!matches) {
      this.since = null;
      return false;
    }
    this.since ??= now;
    this.done = now - this.since >= 450;
    return this.done;
  }
}
