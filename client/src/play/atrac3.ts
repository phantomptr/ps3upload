/** ATRAC3, the sound of some PS3 games in Remote Play: no browser plays it. Two channels, each a sound unit of its own in half of the
 *  packet, 1024 samples at 48 kHz. Written after FFmpeg's decoder (libavcodec/atrac3.c by Maxim Poliakovski and Benjamin Larsson,
 *  LGPL 2.1 or later), without the joint channels, which the PS3 is not known to send. */

const SAMPLES = 1024;
const BAND = 256;

/** The codes of the seven tables: [value, bits] in the order of the codes. */
const near = (n: number) => Array.from({ length: n }, (_, i) => (i & 1 ? (i + 1) / 2 : -i / 2));
const lengths = (...groups: [count: number, bits: number][]) => groups.flatMap(([count, bits]) => Array<number>(count).fill(bits));
const TABLES: [values: number[], bits: number[]][] = [
  [[0, 1, 2, 3, 4, 5, 6, 7, 8], lengths([1, 1], [2, 3], [2, 4], [4, 5])],
  [near(5), lengths([1, 1], [4, 3])],
  [near(7), lengths([1, 1], [2, 3], [4, 4])],
  [near(9), lengths([1, 1], [2, 3], [2, 4], [4, 5])],
  [[...near(7), 7, -7, 4, -4, 5, -5, 6, -6], lengths([1, 2], [2, 3], [6, 4], [2, 5], [4, 6])],
  [[...near(7), 15, -15, ...near(29).slice(7)], lengths([1, 3], [8, 4], [6, 5], [8, 6], [8, 7])],
  [[0, 31, -31, ...near(61).slice(1)], lengths([1, 3], [2, 4], [10, 5], [16, 6], [14, 7], [20, 8])],
];
/** For the next eight bits: the value and how many of them it takes. */
const LOOK = TABLES.map(([values, bits]) => {
  const table = new Int16Array(512);
  let at = 0;
  values.forEach((value, i) => {
    for (const end = at + (1 << (8 - bits[i]!)); at < end; at++) {
      table[at * 2] = value;
      table[at * 2 + 1] = bits[i]!;
    }
  });
  return table;
});
/** Two small values in one code. */
const PAIRS = [0, 0, 0, 1, 0, -1, 1, 0, -1, 0, 1, 1, 1, -1, -1, 1, -1, -1];
const TWO_BITS = [0, 1, -2, -1];
const PLAIN_BITS = [0, 4, 3, 3, 4, 4, 5, 6];
const STEP = [0, 1.5, 2.5, 3.5, 4.5, 7.5, 15.5, 31.5].map((most) => (most ? 1 / most : 0));
const SCALE = Float64Array.from({ length: 64 }, (_, i) => 2 ** ((i - 15) / 3));
const EDGES = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 288, 320, 352, 384, 416, 448, 480, 512, 576, 640, 704, 768, 896, 1024,
];

const WINDOW = new Float32Array(512);
for (let i = 0; i < 128; i++) {
  const a = Math.sin(((i + 0.5) / 256 - 0.5) * Math.PI) + 1;
  const b = Math.sin(((255.5 - i) / 256 - 0.5) * Math.PI) + 1;
  const both = 0.5 * (a * a + b * b);
  WINDOW[i] = WINDOW[511 - i] = a / both;
  WINDOW[255 - i] = WINDOW[256 + i] = b / both;
}
/** The half of the transform that is not a mirror image: outputs 128 to 383. */
const TURN = new Float32Array(BAND * BAND);
for (let n = 0; n < BAND; n++)
  for (let k = 0; k < BAND; k++) TURN[n * BAND + k] = Math.cos((Math.PI / BAND) * (n + 128 + 0.5 + 128) * (k + 0.5)) / -32768;

const HALF = [
  -0.00001461907, -0.00009205479, -0.000056157569, 0.00030117269, 0.0002422519, -0.00085293897, -0.0005205574, 0.0020340169, 0.00078333891, -0.0042153862,
  -0.00075614988, 0.0078402944, -0.000061169922, -0.01344162, 0.0024626821, 0.021736089, -0.007801671, -0.034090221, 0.01880949, 0.054326009, -0.043596379,
  -0.099384367, 0.13207909, 0.46424159,
];
const FILTER = Float32Array.from([...HALF, ...[...HALF].reverse()], (v) => v * 2);

class Bits {
  at = 0;
  constructor(private readonly data: Uint8Array) {}
  get(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++, this.at++) value = (value << 1) | (((this.data[this.at >> 3] ?? 0) >> (7 - (this.at & 7))) & 1);
    return value;
  }
  signed(count: number): number {
    const shift = 32 - count;
    return (this.get(count) << shift) >> shift;
  }
  code(table: Int16Array): number {
    const next = this.get(8);
    this.at -= 8 - table[next * 2 + 1]!;
    return table[next * 2]!;
  }
  get over() {
    return this.at > this.data.length * 8;
  }
}

/** Where the loudness changes in a band: [level, place]. */
type Gains = [level: number, place: number][];

function mantissas(b: Bits, table: number, plain: boolean, out: Int32Array, count: number) {
  if (table === 1) {
    for (let i = 0; i < count >> 1; i++) {
      const code = plain ? b.get(4) : b.code(LOOK[0]!);
      out[i * 2] = plain ? TWO_BITS[code >> 2]! : PAIRS[code * 2]!;
      out[i * 2 + 1] = plain ? TWO_BITS[code & 3]! : PAIRS[code * 2 + 1]!;
    }
  } else for (let i = 0; i < count; i++) out[i] = plain ? b.signed(PLAIN_BITS[table]!) : b.code(LOOK[table - 1]!);
}

/** Two half bands make one of twice the samples. */
class Join {
  private readonly line: Float32Array;
  constructor(private readonly count: number) {
    this.line = new Float32Array(46 + count * 2);
  }
  make(low: Float32Array, high: Float32Array, out: Float32Array) {
    const { line, count } = this;
    for (let i = 0; i < count; i++) {
      line[46 + i * 2] = low[i]! + high[i]!;
      line[47 + i * 2] = low[i]! - high[i]!;
    }
    for (let j = 0; j < count * 2; j += 2) {
      let even = 0;
      let odd = 0;
      for (let i = 0; i < 48; i += 2) {
        even += line[j + i]! * FILTER[i]!;
        odd += line[j + i + 1]! * FILTER[i + 1]!;
      }
      out[j] = odd;
      out[j + 1] = even;
    }
    line.copyWithin(0, count * 2);
  }
}

class Channel {
  private readonly spectrum = new Float32Array(SAMPLES);
  private readonly turned = new Float32Array(512);
  private readonly before = new Float32Array(SAMPLES);
  private readonly bands = new Float32Array(SAMPLES);
  private readonly values = new Int32Array(128);
  private gains: Gains[] = [[], [], [], []];
  private readonly low = new Join(BAND);
  private readonly high = new Join(BAND);
  private readonly all = new Join(BAND * 2);
  private readonly halves = [new Float32Array(512), new Float32Array(512)] as const;

  decode(data: Uint8Array): Float32Array<ArrayBuffer> {
    const b = new Bits(data);
    if (b.get(6) !== 0x28) throw new Error("not a sound unit");
    const coded = b.get(2);
    const next: Gains[] = [[], [], [], []];
    for (let band = 0; band <= coded; band++) {
      for (let n = b.get(3); n > 0; n--) next[band]!.push([b.get(4), b.get(5)]);
      if (next[band]!.some(([, place], i, all) => i > 0 && place <= all[i - 1]![1])) throw new Error("a damaged sound unit");
    }
    // The single tones come first in the data, but are added to the rest.
    const tones = this.tones(b, coded);
    let bands = this.rest(b);
    for (const { at, values } of tones) {
      values.forEach((v, i) => (this.spectrum[at + i]! += v));
      bands = Math.max(bands, (at + values.length + 255) >> 8);
    }
    if (b.over) throw new Error("a sound unit that breaks off");
    for (let band = 0; band < 4; band++) {
      if (band < bands) this.turn(this.spectrum.subarray(band * BAND, (band + 1) * BAND), band % 2 === 1);
      else this.turned.fill(0);
      this.level(band, this.gains[band]!, next[band]!);
    }
    this.gains = next;
    const band = (n: number) => this.bands.subarray(n * BAND, (n + 1) * BAND);
    const out = new Float32Array(SAMPLES);
    this.low.make(band(0), band(1), this.halves[0]);
    this.high.make(band(3), band(2), this.halves[1]);
    this.all.make(this.halves[0], this.halves[1], out);
    return out;
  }

  private tones(b: Bits, coded: number) {
    const tones: { at: number; values: number[] }[] = [];
    const count = b.get(5);
    if (count === 0) return tones;
    const mode = b.get(2);
    if (mode === 2) throw new Error("a damaged sound unit");
    for (let n = 0; n < count; n++) {
      const flags = Array.from({ length: coded + 1 }, () => b.get(1));
      const length = b.get(3) + 1;
      const table = b.get(3);
      if (table <= 1) throw new Error("a damaged sound unit");
      const plain = mode === 3 ? b.get(1) === 1 : mode === 1;
      for (let part = 0; part < (coded + 1) * 4; part++) {
        if (!flags[part >> 2]) continue;
        for (let m = b.get(3); m > 0; m--) {
          const scale = SCALE[b.get(6)]! * STEP[table]!;
          const at = part * 64 + b.get(6);
          if (tones.length >= 64 || b.over) throw new Error("a damaged sound unit");
          const many = Math.min(length, SAMPLES - at);
          mantissas(b, table, plain, this.values, many);
          tones.push({ at, values: Array.from(this.values.subarray(0, many), (v) => v * scale) });
        }
      }
    }
    return tones;
  }

  /** Everything that is no single tone; answers how many of the four bands have something. */
  private rest(b: Bits): number {
    const count = b.get(5) + 1;
    const plain = b.get(1) === 1;
    const tables = Array.from({ length: count }, () => b.get(3));
    const scales = tables.map((table) => (table ? SCALE[b.get(6)]! * STEP[table]! : 0));
    this.spectrum.fill(0);
    tables.forEach((table, i) => {
      if (!table) return;
      const [from, to] = [EDGES[i]!, EDGES[i + 1]!];
      mantissas(b, table, plain, this.values, to - from);
      for (let at = from; at < to; at++) this.spectrum[at] = this.values[at - from]! * scales[i]!;
    });
    return (EDGES[count]! + 255) >> 8;
  }

  /** From frequencies to samples. Every other band is upside down. */
  private turn(spectrum: Float32Array, down: boolean) {
    if (down) spectrum.reverse();
    const { turned } = this;
    for (let n = 0; n < BAND; n++) {
      let sum = 0;
      for (let k = 0, at = n * BAND; k < BAND; k++, at++) sum += spectrum[k]! * TURN[at]!;
      turned[n + 128] = sum;
    }
    for (let n = 0; n < 128; n++) {
      turned[n] = -turned[255 - n]!;
      turned[511 - n] = turned[256 + n]!;
    }
    for (let n = 0; n < 512; n++) turned[n]! *= WINDOW[n]!;
  }

  /** Joins it to the end of the packet before, as loud as that says. */
  private level(band: number, now: Gains, next: Gains) {
    const { turned, before, bands } = this;
    const from = band * BAND;
    const scale = next.length ? 2 ** (4 - next[0]![0]) : 1;
    let n = 0;
    now.forEach(([level, place], i) => {
      let loud = 2 ** (4 - level);
      const change = 2 ** (-((now[i + 1]?.[0] ?? 4) - level) / 8);
      for (const start = place * 8; n < start; n++) bands[from + n] = (turned[n]! * scale + before[from + n]!) * loud;
      for (const end = place * 8 + 8; n < end; n++, loud *= change) bands[from + n] = (turned[n]! * scale + before[from + n]!) * loud;
    });
    for (; n < BAND; n++) bands[from + n] = turned[n]! * scale + before[from + n]!;
    before.set(turned.subarray(BAND), from);
  }
}

export class Atrac3 {
  private readonly channels = [new Channel(), new Channel()] as const;
  /** One packet: left and right. Throws when it is damaged. */
  decode(data: Uint8Array): Float32Array<ArrayBuffer>[] {
    const half = data.length >> 1;
    return this.channels.map((c, i) => c.decode(data.subarray(i * half, (i + 1) * half)));
  }
}
