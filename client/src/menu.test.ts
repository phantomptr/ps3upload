import { expect, test } from "vitest";
import { type Field, MenuPicture } from "./menu";

const [W, H, STEP] = [64, 32, 3];
const THIRDS = [[1, 1], [0, 0], [2, 2], [2, 0], [0, 2], [1, 0], [1, 2], [0, 1], [2, 1]] as const;
type Scene = (x: number, y: number) => number;

/** What the PS3 sends the `n`th time of a screen of 192 x 96. */
function sent(scene: Scene, n: number): [Field, Uint8ClampedArray] {
  const [right, down] = THIRDS[Math.floor(n / 2) % 9]!;
  const field = { width: W, height: H, first: n % 2, step: STEP, right, down };
  const lines = new Uint8ClampedArray((W * H * 4) / 2).fill(255);
  for (let y = 0; y < H / 2; y++) {
    for (let x = 0; x < W; x++) lines.fill(scene(x * STEP + right, (2 * y + field.first) * STEP + down), (y * W + x) * 4, (y * W + x) * 4 + 3);
  }
  return [field, lines];
}
/** Strokes as wide as in the PS3's small letters, never the same twice, with a line of room between the rows. */
const stroke = (x: number, y: number) => {
  const [a, b] = [Math.floor(x / 4), Math.floor(y / 4)];
  const mixed = Math.imul(a * 374761393 + b * 668265263, 1274126177) >>> 0;
  return b % 4 !== 3 && (mixed >>> 20) % 10 < 4;
};
const letters: Scene = (x, y) => (stroke(x, y) ? 230 : 110);

/** How far the fine picture is from the screen, at most. */
function worst(p: MenuPicture, scene: Scene) {
  let far = 0;
  for (let y = 0; y < H * STEP; y++) for (let x = 0; x < W * STEP; x++) far = Math.max(far, Math.abs(p.fine[(y * W * STEP + x) * 4]! - scene(x, y)));
  return far;
}
function usual(p: MenuPicture, scene: Scene) {
  let sum = 0;
  for (let y = 0; y < H * STEP; y++) for (let x = 0; x < W * STEP; x++) sum += Math.abs(p.fine[(y * W * STEP + x) * 4]! - scene(x, y));
  return sum / (W * H * STEP * STEP);
}
const share = (p: MenuPicture) => p.still.reduce((n, v) => n + Number(v > 127), 0) / p.still.length;

test("a menu that stands still is as fine as on the TV", () => {
  const p = new MenuPicture(W, H, STEP);
  for (let n = 0; n < 16; n++) p.add(...sent(letters, n));
  expect(share(p)).toBe(0); // points are missing yet
  for (let n = 16; n < 60; n++) p.add(...sent(letters, n));
  expect(share(p)).toBeGreaterThan(0.99);
  expect(worst(p, letters)).toBeLessThan(70);
  expect(usual(p, letters)).toBeLessThan(8);
});

test("letters stay fine while the light behind them changes", () => {
  const p = new MenuPicture(W, H, STEP);
  const scene = (n: number): Scene => (x, y) => (stroke(x, y) ? 230 : 110 + 12 * Math.sin(y / 30 + n / 12));
  for (let n = 0; n < 80; n++) p.add(...sent(scene(n), n));
  expect(share(p)).toBeGreaterThan(0.9);
  expect(usual(p, scene(79))).toBeLessThan(8);
});

test("on a 720p screen every other point comes, and all of them after 8 times", () => {
  const p = new MenuPicture(W, H, 2);
  const halves = [[0, 0], [1, 1], [1, 0], [0, 1]] as const;
  for (let n = 0; n < 40; n++) {
    const [right, down] = halves[Math.floor(n / 2) % 4]!;
    const lines = new Uint8ClampedArray((W * H * 4) / 2).fill(255);
    for (let y = 0; y < H / 2; y++) for (let x = 0; x < W; x++) lines.fill(letters(x * 2 + right, (2 * y + (n % 2)) * 2 + down), (y * W + x) * 4, (y * W + x) * 4 + 3);
    p.add({ width: W, height: H, first: n % 2, step: 2, right, down }, lines);
  }
  expect(share(p)).toBeGreaterThan(0.99);
  let sum = 0;
  for (let y = 0; y < H * 2; y++) for (let x = 0; x < W * 2; x++) sum += Math.abs(p.fine[(y * W * 2 + x) * 4]! - letters(x, y));
  expect(sum / (W * H * 4)).toBeLessThan(8);
});

test("without a graphics chip the fine points lie over the coarse picture where it stands still", () => {
  const p = new MenuPicture(W, H, STEP);
  const [field, lines] = sent(letters, 4); // the point at the right and at the bottom of its place
  p.add(field, lines);
  expect(p.shift).toEqual([1, 1]);
  expect(p.seeThrough().some((v, i) => i % 4 === 3 && v > 0)).toBe(false);
  for (let n = 0; n < 60; n++) p.add(...sent(letters, n));
  p.still[0] = 0;
  const layer = p.seeThrough();
  const alpha = (x: number, y: number) => layer[(y * p.fineWidth + x) * 4 + 3];
  expect([alpha(0, 0), alpha(2, 2), alpha(3, 0), alpha(0, 3)]).toEqual([0, 0, 255, 255]);
});

test("something that moves is not taken for still", () => {
  const p = new MenuPicture(W, H, STEP);
  for (let n = 0; n < 60; n++) p.add(...sent((x, y) => letters(x + 5 * n, y + n), n));
  expect(share(p)).toBeLessThan(0.05);
});

test("a text that goes by is not two texts, one through the other, and the ones beside it stay fine", () => {
  const p = new MenuPicture(W, H, STEP);
  const inLine = (y: number) => y >= 48 && y < 72;
  const scene = (n: number): Scene => (x, y) => letters(inLine(y) ? x + 8 * n : x, y);
  let [far, places, odd] = [0, 0, 0];
  for (let n = 0; n < 120; n++) {
    p.add(...sent(scene(n), n));
    if (n < 90) continue;
    for (let y = 16; y < 24; y++) {
      for (let x = 0; x < W; x++, places++) {
        let now = 0;
        for (let i = 0; i < 9; i++) now += scene(n)(x * STEP + (i % 3), y * STEP + Math.floor(i / 3)) / 9;
        far += (p.coarse[(y * W + x) * 4]! - now) ** 2;
        // Each line in between is made of its neighbours.
        if (y % 2 !== n % 2 && y > 16 && y < 23) odd = Math.max(odd, Math.abs(p.coarse[(y * W + x) * 4]! - (p.coarse[((y - 1) * W + x) * 4]! + p.coarse[((y + 1) * W + x) * 4]!) / 2));
      }
    }
  }
  expect(odd).toBeLessThanOrEqual(1);
  expect(Math.sqrt(far / places)).toBeLessThan(45); // 56 with lines of two times
  const beside = p.still.filter((_, i) => i < 14 * W || i >= 26 * W);
  expect(beside.filter((v) => v > 127).length / beside.length).toBeGreaterThan(0.98);
});

test("after a step in the menu nothing of the old picture is left", () => {
  const p = new MenuPicture(W, H, STEP);
  for (let n = 0; n < 40; n++) p.add(...sent(letters, n));
  const next: Scene = (x, y) => letters(x + 3, y + 1);
  p.add(...sent(next, 40));
  p.add(...sent(next, 41));
  expect(share(p)).toBeLessThan(0.03);
  for (let n = 42; n < 100; n++) p.add(...sent(next, n));
  expect(share(p)).toBeGreaterThan(0.99);
  expect(usual(p, next)).toBeLessThan(8);
});

test("the coarse picture is always the newest", () => {
  const p = new MenuPicture(W, H, STEP);
  p.add(...sent(() => 200, 0));
  p.add(...sent(() => 90, 1));
  expect([p.coarse[0], p.coarse[W * 4]]).toEqual([200, 90]);
  p.add(...sent(() => 90, 2));
  expect(p.coarse[0]).toBe(90);
});
