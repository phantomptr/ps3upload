/** MPEG-4 video (ISO/IEC 14496-2) as the PS3 sends it in Remote Play when it is asked for its largest picture, 864 x 480. No
 *  browser plays that kind, so it is decoded here: rectangular pictures, whole ones (I) and ones made from the one
 *  before (P). Everything else of that standard the PS3 does not use; it is refused. */
import { CBPY, DC_COLOUR, DC_LUMA, DC_SCALE_COLOUR, DC_SCALE_LUMA, INTER, INTRA, MCBPC_I, MCBPC_P, MOTION } from "./mpeg4.tables";

/** Looks codes up: for every following `most` bits the number of the code there, and how long it is. */
class Codes {
  private readonly table: Int16Array;
  constructor(
    list: number[],
    private readonly most: number,
  ) {
    this.table = new Int16Array(1 << most).fill(-1);
    for (let i = 0; i < list.length; i += 2) {
      const [code, bits] = [list[i]!, list[i + 1]!];
      if (bits > 0) this.table.fill((i << 3) | bits, code << (most - bits), (code + 1) << (most - bits));
    }
  }
  read(b: Bits): number {
    const found = this.table[b.peek(this.most)]!;
    if (found < 0) throw new Error("a code that does not exist");
    b.at += found & 15;
    return found >> 4;
  }
}

class Bits {
  at = 0;
  constructor(private readonly data: Uint8Array) {}
  get left() {
    return this.data.length * 8 - this.at;
  }
  /** Up to 24. After the end there are zeros. */
  peek(n: number): number {
    const { data, at } = this;
    const i = at >> 3;
    const four = ((data[i] ?? 0) << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0);
    return n === 0 ? 0 : (four << (at & 7)) >>> (32 - n);
  }
  read(n: number): number {
    const value = this.peek(n);
    this.at += n;
    return value;
  }
  flag(): boolean {
    return this.read(1) === 1;
  }
}

const mcbpcI = new Codes(MCBPC_I, 9);
const mcbpcP = new Codes(MCBPC_P, 13);
const cbpy = new Codes(CBPY, 6);
const motion = new Codes(MOTION, 12);
const dcLuma = new Codes(DC_LUMA, 11);
const dcColour = new Codes(DC_COLOUR, 12);

/** Zeros and numbers of blocks. */
class Runs {
  readonly codes: Codes;
  readonly run: Uint8Array;
  readonly level: Uint8Array;
  readonly last: number;
  readonly escape: number;
  /** The largest number for so many zeros, and the most zeros before a number; of the last ones from 64 on. */
  readonly mostLevel = new Uint8Array(128);
  readonly mostRun = new Uint8Array(128);
  constructor(t: typeof INTRA) {
    this.codes = new Codes(t.codes, 12);
    this.run = Uint8Array.from(t.run);
    this.level = Uint8Array.from(t.level);
    this.last = t.last;
    this.escape = t.run.length;
    t.run.forEach((run, i) => {
      const [level, last] = [t.level[i]!, i >= t.last ? 64 : 0];
      this.mostLevel[last + run] = Math.max(this.mostLevel[last + run]!, level);
      this.mostRun[last + level] = Math.max(this.mostRun[last + level]!, run);
    });
  }
}
const intra = new Runs(INTRA);
const inter = new Runs(INTER);

/** The orders in which the numbers of a block come. */
const zigzag = new Uint8Array(64);
for (let i = 0, x = 0, y = 0; i < 64; i++) {
  zigzag[i] = y * 8 + x;
  if ((x + y) % 2 === 0) {
    if (x === 7) y++;
    else if (y === 0) x++;
    else [x, y] = [x + 1, y - 1];
  } else if (y === 7) x++;
  else if (x === 0) y++;
  else [x, y] = [x - 1, y + 1];
}
const flat = Uint8Array.of(
  0, 1, 2, 3, 8, 9, 16, 17, 10, 11, 4, 5, 6, 7, 15, 14, 13, 12, 19, 18, 24, 25, 32, 33, 26, 27, 20, 21, 22, 23, 28, 29,
  30, 31, 34, 35, 40, 41, 48, 49, 42, 43, 36, 37, 38, 39, 44, 45, 46, 47, 50, 51, 56, 57, 58, 59, 52, 53, 54, 55, 60, 61, 62, 63,
);
/** The same on its side. */
const upright = flat.map((n) => (n % 8) * 8 + (n >> 3));

/** Back from waves to points, all in whole numbers (13 bits after the point). */
const [C1, C2, C3, C4, C5, C6, C7] = [1, 2, 3, 4, 5, 6, 7].map((k) => Math.round(Math.cos((k * Math.PI) / 16) * Math.SQRT2 * 8192)) as [
  number, number, number, number, number, number, number,
];
function eight(b: Int32Array, at: number, by: number, round: number, shift: number) {
  const s0 = b[at]!;
  const s1 = b[at + by]!;
  const s2 = b[at + 2 * by]!;
  const s3 = b[at + 3 * by]!;
  const s4 = b[at + 4 * by]!;
  const s5 = b[at + 5 * by]!;
  const s6 = b[at + 6 * by]!;
  const s7 = b[at + 7 * by]!;
  const a = (s0 + s4) * C4 + round;
  const c = (s0 - s4) * C4 + round;
  const d = s2 * C2 + s6 * C6;
  const e = s2 * C6 - s6 * C2;
  const e0 = a + d;
  const e3 = a - d;
  const e1 = c + e;
  const e2 = c - e;
  const o0 = s1 * C1 + s3 * C3 + s5 * C5 + s7 * C7;
  const o1 = s1 * C3 - s3 * C7 - s5 * C1 - s7 * C5;
  const o2 = s1 * C5 - s3 * C1 + s5 * C7 + s7 * C3;
  const o3 = s1 * C7 - s3 * C5 + s5 * C3 - s7 * C1;
  b[at] = (e0 + o0) >> shift;
  b[at + 7 * by] = (e0 - o0) >> shift;
  b[at + by] = (e1 + o1) >> shift;
  b[at + 6 * by] = (e1 - o1) >> shift;
  b[at + 2 * by] = (e2 + o2) >> shift;
  b[at + 5 * by] = (e2 - o2) >> shift;
  b[at + 3 * by] = (e3 + o3) >> shift;
  b[at + 4 * by] = (e3 - o3) >> shift;
}
function toPoints(b: Int32Array) {
  // Two bits more than whole numbers in between. Both ways together make it 8 times as large.
  for (let y = 0; y < 64; y += 8) eight(b, y, 1, 1 << 10, 11);
  for (let x = 0; x < 8; x++) eight(b, x, 8, 1 << 17, 18);
}

/** One picture: brightness, and the colours at half the width and height. The planes are as wide as `width`. */
export interface Planes {
  width: number;
  height: number;
  y: Uint8ClampedArray;
  u: Uint8ClampedArray;
  v: Uint8ClampedArray;
}

const NOTHING = 1024;
const clamp = (n: number, low: number, high: number) => (n < low ? low : n > high ? high : n);
/** Divides and rounds to the nearest, halves away from 0. */
const near = (n: number, by: number) => (n >= 0 ? Math.floor((n + (by >> 1)) / by) : -Math.floor((-n + (by >> 1)) / by));
const middle = (a: number, b: number, c: number) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

export class Mpeg4 {
  private width = 0;
  private height = 0;
  private timeBits = 1;
  private across = 0;
  private now: Planes | null = null;
  private before: Planes | null = null;

  /** For each block (4 of brightness, 2 of colour in a macroblock): its mean, its first row and first column, for the
   *  ones to the right and below. */
  private means = new Int16Array(0);
  private sides = new Int16Array(0);
  /** Of each macroblock: the quantiser when it stands on its own, or 0. */
  private own = new Uint8Array(0);
  /** Four for each macroblock, x and y in half points. */
  private moves = new Int16Array(0);
  private readonly block = new Int32Array(64);

  /** For each 8 x 8 points, row after row: how far away they were in the picture before, across and down, in half points. */
  motion(): { across: number; down: number; half: Int16Array<ArrayBuffer> } {
    const { across, moves } = this;
    const down = this.height / 8;
    const half = new Int16Array(across * 2 * down * 2);
    for (let y = 0, i = 0; y < down; y++) {
      for (let x = 0; x < across * 2; x++) {
        const at = ((y >> 1) * across + (x >> 1)) * 8 + ((y & 1) * 2 + (x & 1)) * 2;
        half[i++] = moves[at]!;
        half[i++] = moves[at + 1]!;
      }
    }
    return { across: across * 2, down, half };
  }

  /** What a packet has. Null: no picture (its settings only, or one that is as the one before). */
  decode(data: Uint8Array): Planes | null {
    let shown: Planes | null = null;
    for (let i = 0; i + 4 < data.length; i++) {
      if (data[i] !== 0 || data[i + 1] !== 0 || data[i + 2] !== 1) continue;
      const kind = data[i + 3]!;
      const rest = data.subarray(i + 4);
      if (kind >= 0x20 && kind <= 0x2f) this.settings(new Bits(rest));
      else if (kind === 0xb6) {
        shown = this.picture(new Bits(rest)) ?? shown;
        break;
      }
      i += 3;
    }
    return shown;
  }

  private settings(b: Bits) {
    const no = (what: boolean, name: string) => {
      if (what) throw new Error(`not made for ${name}`);
    };
    b.at += 9;
    let version = 1;
    if (b.flag()) {
      version = b.read(4);
      b.at += 3;
    }
    if (b.read(4) === 15) b.at += 16;
    if (b.flag()) {
      b.at += 3;
      if (b.flag()) b.at += 79;
    }
    no(b.read(2) !== 0, "shapes");
    b.at += 1;
    const ticks = b.read(16);
    b.at += 1;
    this.timeBits = Math.max(1, 32 - Math.clz32(ticks - 1));
    if (b.flag()) b.at += this.timeBits;
    b.at += 1;
    const width = b.read(13);
    b.at += 1;
    const height = b.read(13);
    b.at += 1;
    no(b.flag(), "half pictures");
    no(!b.flag(), "overlapping blocks");
    no(b.read(version === 1 ? 1 : 2) !== 0, "sprites");
    no(b.flag(), "more than 8 bits");
    no(b.flag(), "tables of quantisers");
    if (version !== 1) no(b.flag(), "quarter points");
    no(!b.flag(), "estimates");
    b.at += 1; // marks to go on from after an error may come; the PS3 has none
    no(b.flag(), "data in parts");
    no(width < 16 || height < 16 || width > 1920 || height > 1088 || width % 16 > 0 || height % 16 > 0, "this size");
    if (width === this.width && height === this.height) return;
    [this.width, this.height, this.across] = [width, height, width / 16];
    const all = this.across * (height / 16);
    this.now = this.before = null;
    this.means = new Int16Array(all * 6);
    this.sides = new Int16Array(all * 6 * 16);
    this.own = new Uint8Array(all);
    this.moves = new Int16Array(all * 8);
  }

  private planes(): Planes {
    const { width, height } = this;
    return {
      width,
      height,
      y: new Uint8ClampedArray(width * height),
      u: new Uint8ClampedArray((width * height) / 4),
      v: new Uint8ClampedArray((width * height) / 4),
    };
  }

  private picture(b: Bits): Planes | null {
    if (!this.width) return null;
    const kind = b.read(2);
    while (b.flag()) if (b.left <= 0) throw new Error("no time");
    b.at += 1 + this.timeBits + 1;
    if (!b.flag()) return null;
    if (kind > 1) throw new Error("not made for this kind of picture");
    // Made from one that never came.
    if (kind === 1 && !this.now) return null;
    const rounds = kind === 1 ? b.read(1) : 0;
    const threshold = [99, 13, 15, 17, 19, 21, 23, 0][b.read(3)]!;
    let quantiser = b.read(5);
    const far = kind === 1 ? b.read(3) : 0;
    if (quantiser === 0 || (kind === 1 && far === 0)) throw new Error("a damaged picture");
    const to = this.before ?? this.planes();
    const from = this.now;
    const { own, moves, across } = this;
    // Until it is complete there is no picture to go on from.
    this.now = null;
    this.before = from ?? to;
    for (let at = 0, my = 0; my < this.height / 16; my++) {
      for (let mx = 0; mx < across; mx++, at++) {
        if (b.left <= 0) throw new Error("a picture that breaks off");
        if (kind === 1 && b.flag()) {
          own[at] = 0;
          moves.fill(0, at * 8, at * 8 + 8);
          this.moved(from!, to, mx, my, at, false, 0);
          continue;
        }
        // 0: moved, 1: of its own, 2 and 3: the same with another quantiser, 4: moved in four parts, 6: that and another quantiser.
        let what: number;
        let colour: number;
        do {
          const code = kind === 1 ? mcbpcP.read(b) : mcbpcI.read(b);
          what = kind === 1 ? code >> 2 : code >> 2 === 2 ? 5 : (code >> 2) * 2 + 1;
          colour = code & 3;
          // Stuffing: in a picture made from another one, the mark for "as before" comes once more after it.
          if (what === 5 && kind === 1 && b.flag()) what = -1;
        } while (what === 5);
        if (what < 0) {
          own[at] = 0;
          moves.fill(0, at * 8, at * 8 + 8);
          this.moved(from!, to, mx, my, at, false, 0);
          continue;
        }
        const alone = what === 1 || what === 3;
        const guess = alone && b.flag();
        const luma = cbpy.read(b) ^ (alone ? 0 : 15);
        const filled = (luma << 2) | colour;
        const apart = quantiser < threshold;
        if (what === 2 || what === 3 || what === 6) quantiser = clamp(quantiser + [-1, -2, 1, 2][b.read(2)]!, 1, 31);
        if (alone) {
          own[at] = quantiser;
          moves.fill(0, at * 8, at * 8 + 8);
          for (let n = 0; n < 6; n++) this.ownBlock(b, to, mx, my, at, n, quantiser, (filled >> (5 - n)) & 1, guess, apart);
          continue;
        }
        own[at] = 0;
        const parts = what >= 4;
        for (let n = 0; n < (parts ? 4 : 1); n++) this.move(b, mx, my, at, n, far);
        if (!parts) for (let n = 2; n < 8; n++) moves[at * 8 + n] = moves[at * 8 + (n & 1)]!;
        this.moved(from!, to, mx, my, at, parts, rounds);
        for (let n = 0; n < 6; n++) if ((filled >> (5 - n)) & 1) this.change(b, to, mx, my, n, quantiser);
      }
    }
    // `to` is `before` only while there is none.
    [this.now, this.before] = [to, from];
    return to;
  }

  /** How far part `n` of a macroblock moved: as the ones around it, and a difference. */
  private move(b: Bits, mx: number, my: number, at: number, n: number, far: number) {
    const { moves, across } = this;
    const x = mx * 2 + (n & 1);
    const y = my * 2 + (n >> 1);
    const place = (px: number, py: number) => ((py >> 1) * across + (px >> 1)) * 8 + ((py & 1) * 2 + (px & 1)) * 2;
    // Left, above, and to the right above (for the last part: to the left above).
    const near3 = [
      [x - 1, y],
      [x, y - 1],
      n === 3 ? [x - 1, y - 1] : [n === 0 ? x + 2 : x + 1, y - 1],
    ] as const;
    const known = near3.map(([px, py]) => (px >= 0 && py >= 0 && px < across * 2 ? place(px, py) : -1));
    const some = known.filter((p) => p >= 0);
    for (let i = 0; i < 2; i++) {
      const [l, u, r] = known.map((p) => (p >= 0 ? moves[p + i]! : some.length === 1 ? moves[some[0]! + i]! : 0)) as [number, number, number];
      let value = middle(l, u, r);
      const code = motion.read(b);
      if (code > 0) {
        const less = b.flag();
        const by = ((code - 1) << (far - 1)) + b.read(far - 1) + 1;
        const range = 32 << (far - 1);
        value += less ? -by : by;
        if (value < -range) value += 2 * range;
        else if (value >= range) value -= 2 * range;
      }
      moves[at * 8 + n * 2 + i] = value;
    }
  }

  /** The macroblock as it was, from where it was. */
  private moved(from: Planes, to: Planes, mx: number, my: number, at: number, parts: boolean, rounds: number) {
    const { moves, width, height } = this;
    const m = at * 8;
    let dx: number;
    let dy: number;
    if (parts) {
      [dx, dy] = [0, 0];
      for (let n = 0; n < 4; n++) {
        const [px, py] = [moves[m + n * 2]!, moves[m + n * 2 + 1]!];
        copy(from.y, to.y, width, height, mx * 16 + (n & 1) * 8, my * 16 + (n >> 1) * 8, 8, px, py, rounds);
        dx += px;
        dy += py;
      }
      [dx, dy] = [sixteenth(dx), sixteenth(dy)];
    } else {
      [dx, dy] = [moves[m]!, moves[m + 1]!];
      copy(from.y, to.y, width, height, mx * 16, my * 16, 16, dx, dy, rounds);
      // In half points of the colours: a quarter counts as a half.
      [dx, dy] = [(dx >> 1) | (dx & 1), (dy >> 1) | (dy & 1)];
    }
    copy(from.u, to.u, width / 2, height / 2, mx * 8, my * 8, 8, dx, dy, rounds);
    copy(from.v, to.v, width / 2, height / 2, mx * 8, my * 8, 8, dx, dy, rounds);
  }

  /** The numbers of a block from place `i` on, in this order. */
  private numbers(b: Bits, runs: Runs, order: Uint8Array, i: number) {
    const { block } = this;
    for (;;) {
      let code = runs.codes.read(b);
      let run: number;
      let level: number;
      let last: number;
      if (code !== runs.escape) {
        [run, level, last] = [runs.run[code]!, runs.level[code]!, code >= runs.last ? 64 : 0];
        if (b.flag()) level = -level;
      } else if (b.peek(2) !== 3) {
        // 0: a larger number; 1 and 0: more zeros.
        const zeros = b.flag();
        if (zeros) b.at += 1;
        code = runs.codes.read(b);
        if (code === runs.escape) throw new Error("a code that does not exist");
        [run, level, last] = [runs.run[code]!, runs.level[code]!, code >= runs.last ? 64 : 0];
        if (zeros) run += runs.mostRun[last + level]! + 1;
        else level += runs.mostLevel[last + run]!;
        if (b.flag()) level = -level;
      } else {
        b.at += 2;
        last = b.read(1) * 64;
        run = b.read(6);
        b.at += 1;
        level = (b.read(12) << 20) >> 20;
        b.at += 1;
      }
      i += run;
      if (i > 63) throw new Error("a block with too much in it");
      block[order[i++]!] = level;
      if (last) return;
    }
  }

  /** A block that stands on its own. Its mean, and with `guess` its first row or column, are told as differences to the
   *  one above or to the left. */
  private ownBlock(b: Bits, to: Planes, mx: number, my: number, at: number, n: number, q: number, filled: number, guess: boolean, apart: boolean) {
    const { block, own, means, sides, across } = this;
    block.fill(0);
    const scale = (n < 4 ? DC_SCALE_LUMA : DC_SCALE_COLOUR)[q]!;
    if (apart) {
      const bits = (n < 4 ? dcLuma : dcColour).read(b);
      if (bits > 0) {
        const value = b.read(bits);
        block[0] = value >> (bits - 1) ? value : value - (1 << bits) + 1;
        if (bits > 8) b.at += 1;
      }
    }
    // Left, above, left above: the macroblock, and the block in it.
    const l = n === 1 || n === 3 ? at : mx > 0 ? at - 1 : -1;
    const u = n === 2 || n === 3 ? at : my > 0 ? at - across : -1;
    const lu = n === 3 ? at : n === 1 ? u : n === 2 ? l : mx > 0 && my > 0 ? at - across - 1 : -1;
    const [ln, un, dn] = n < 4 ? [n ^ 1, n ^ 2, n ^ 3] : [n, n, n];
    const mean = (mb: number, k: number) => (mb >= 0 && own[mb]! > 0 ? means[mb * 6 + k]! : NOTHING);
    const [left, above, corner] = [mean(l, ln), mean(u, un), mean(lu, dn)];
    const fromAbove = Math.abs(left - corner) < Math.abs(corner - above);
    if (filled) this.numbers(b, intra, !guess ? zigzag : fromAbove ? flat : upright, apart ? 1 : 0);
    block[0] = block[0]! + near(fromAbove ? above : left, scale);
    if (guess) {
      const mb = fromAbove ? u : l;
      const its = mb >= 0 ? own[mb]! : 0;
      if (its > 0) {
        const side = (mb * 6 + (fromAbove ? un : ln)) * 16 + (fromAbove ? 0 : 8);
        const by = fromAbove ? 1 : 8;
        for (let i = 1; i < 8; i++) {
          const there = sides[side + i]!;
          if (there) block[i * by] = block[i * by]! + (its === q ? there : near(there * its, q));
        }
      }
    }
    const mine = (at * 6 + n) * 16;
    for (let i = 1; i < 8; i++) [sides[mine + i], sides[mine + 8 + i]] = [block[i]!, block[i * 8]!];
    const dc = clamp(block[0]! * scale, 0, 2047);
    means[at * 6 + n] = dc;
    this.larger(q);
    block[0] = dc;
    toPoints(block);
    const [plane, wide, start] = this.where(to, mx, my, n);
    for (let y = 0, i = 0, p = start; y < 8; y++, p += wide) for (let x = 0; x < 8; x++, i++) plane[p + x] = block[i]!;
  }

  /** What is different from the picture before. */
  private change(b: Bits, to: Planes, mx: number, my: number, n: number, q: number) {
    const { block } = this;
    block.fill(0);
    this.numbers(b, inter, zigzag, 0);
    this.larger(q);
    toPoints(block);
    const [plane, wide, start] = this.where(to, mx, my, n);
    for (let y = 0, i = 0, p = start; y < 8; y++, p += wide) {
      for (let x = 0; x < 8; x++, i++) if (block[i]) plane[p + x] = plane[p + x]! + block[i]!;
    }
  }

  /** The numbers as large as they were. */
  private larger(q: number) {
    const { block } = this;
    const more = q % 2 ? q : q - 1;
    for (let i = 0; i < 64; i++) {
      const level = block[i]!;
      if (level) block[i] = clamp(level > 0 ? level * 2 * q + more : level * 2 * q - more, -2048, 2047);
    }
  }

  private where(to: Planes, mx: number, my: number, n: number): [Uint8ClampedArray, number, number] {
    const { width } = this;
    if (n < 4) return [to.y, width, (my * 16 + (n >> 1) * 8) * width + mx * 16 + (n & 1) * 8];
    return [n === 4 ? to.u : to.v, width / 2, my * 8 * (width / 2) + mx * 8];
  }
}

/** Four moves together, for the colours: to the nearest half point, as the standard has it. */
const sixteenth = (sum: number) => (sum >> 4) * 2 + [0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2][sum & 15]!;

const edge = new Uint8ClampedArray(17 * 17);
/** `size` x `size` points at (x, y), from (dx, dy) half points away. Outside of the picture its edge goes on. */
function copy(from: Uint8ClampedArray, to: Uint8ClampedArray, width: number, height: number, x: number, y: number, size: number, dx: number, dy: number, rounds: number) {
  const [sx, sy] = [x + (dx >> 1), y + (dy >> 1)];
  const [hx, hy] = [dx & 1, dy & 1];
  let wide = width;
  let at = sy * width + sx;
  if (sx < 0 || sy < 0 || sx + size + hx > width || sy + size + hy > height) {
    for (let j = 0, i = 0; j <= size; j++) {
      const row = clamp(sy + j, 0, height - 1) * width;
      for (let k = 0; k <= size; k++, i++) edge[i] = from[row + clamp(sx + k, 0, width - 1)]!;
    }
    from = edge;
    wide = size + 1;
    at = 0;
  }
  let p = y * width + x;
  if (!hx && !hy) {
    for (let j = 0; j < size; j++, p += width, at += wide) for (let k = 0; k < size; k++) to[p + k] = from[at + k]!;
  } else if (hx && hy) {
    const round = 2 - rounds;
    for (let j = 0; j < size; j++, p += width, at += wide) {
      for (let k = 0; k < size; k++) to[p + k] = (from[at + k]! + from[at + k + 1]! + from[at + wide + k]! + from[at + wide + k + 1]! + round) >> 2;
    }
  } else {
    const [other, round] = [hx ? 1 : wide, 1 - rounds];
    for (let j = 0; j < size; j++, p += width, at += wide) for (let k = 0; k < size; k++) to[p + k] = (from[at + k]! + from[at + other + k]! + round) >> 1;
  }
}

/** As the page shows it: red, green, blue and 255. The PS3's colours are those of old TVs (BT.601), 16 to 235. The colours
 *  have a quarter of the points; what is between them is their middle. */
export function toColours({ width, height, y, u, v }: Planes, into: Uint8ClampedArray) {
  const half = width / 2;
  const us = new Int16Array(half + 1);
  const vs = new Int16Array(half + 1);
  for (let row = 0, i = 0, o = 0; row < height; row++) {
    const near = (row >> 1) * half;
    const other = clamp((row >> 1) + (row & 1 ? 1 : -1), 0, height / 2 - 1) * half;
    // Four times as much, less the 128 that stands for none.
    for (let x = 0; x < half; x++) {
      us[x] = 3 * u[near + x]! + u[other + x]! - 512;
      vs[x] = 3 * v[near + x]! + v[other + x]! - 512;
    }
    [us[half], vs[half]] = [us[half - 1]!, vs[half - 1]!];
    for (let x = 0; x < width; x++, i++, o += 4) {
      const [c, next] = [x >> 1, (x + 1) >> 1];
      const cu = us[c]! + us[next]!;
      const cv = vs[c]! + vs[next]!;
      const light = (y[i]! - 16) * 76309 + 32768;
      into[o] = (light + cv * 13075) >> 16;
      into[o + 1] = (light - cu * 3209 - cv * 6660) >> 16;
      into[o + 2] = (light + cu * 16525) >> 16;
      into[o + 3] = 255;
    }
  }
}
