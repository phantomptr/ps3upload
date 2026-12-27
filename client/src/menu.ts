/** Puts the menu's picture together (engine: play.rs; on the PS3: ps3/play). Every time the PS3 sends half the lines of
 *  a picture that has every third point of the screen, each pair of times another third. So a menu that stands still is
 *  complete after 18 times, a bit over two seconds: as fine as on the TV. Until then, and where something moves, there is
 *  the coarse picture of just now.
 *
 *  Nothing in that menu stands quite still: waves go by, and the light changes. So what is kept of a point is how much it
 *  differs from the places around it, and how bright these are comes from the newest picture. */

export interface Field {
  /** Of the coarse picture. 0: a game has the screen. */
  width: number;
  height: number;
  /** It has the even (0) or the odd (1) lines. */
  first: number;
  /** One of so many points and lines was read, and which one. */
  step: number;
  right: number;
  down: number;
}

/** The same point some time later. When its difference changed by this much, there is something else now. */
const OTHER = 40;
const OTHER_AT_EDGES = 0.45;
/** Changes that are smaller are waves going by. Where they are more than this the coarse picture is better; on letters
 *  they are lost beside the letters' own edges. */
const RESTLESS = 5;
const RESTLESS_AT_EDGES = 0.28;
/** How bright it is around a place: the middle of so many places to each side, in this line and the ones above and below.
 *  The waves are long and flat, so they are in it; letters are not, whichever of their points were read. */
const SIDE = 7;
/** This much of what is new counts each time, or all of it when it changed by a lot. */
const NEW = 0.5;
const A_LOT = 16;
/** No wave does this: another screen. */
const ANOTHER = 40;
/** Places in a tile. When more than a few of them are something else, or it is brighter or darker in most of them, all of
 *  the tile is new and leaves nothing of the old behind. One or two are only the stars of the menu. */
const TILE_W = 8;
const TILE_H = 8;
const FEW = 20;
const IS_OTHER = 4;
/** A text that goes by becomes something else again and again. A new screen does so only until each of its points came once
 *  (18 times), so what still does it after so many times goes by, and is taken for that until it did not for as long. */
const GOES_BY = 20;

export class MenuPicture {
  readonly width: number;
  readonly height: number;
  readonly step: number;
  readonly fineWidth: number;
  readonly fineHeight: number;
  /** The coarse picture, RGBA. */
  readonly coarse: Uint8ClampedArray<ArrayBuffer>;
  /** All points of the screen, as far as they were seen. */
  readonly fine: Uint8ClampedArray<ArrayBuffer>;
  /** For each place of the coarse picture: 0 (take the coarse one) to 255 (the fine one). */
  readonly still: Uint8Array<ArrayBuffer>;
  /** Where the points of the coarse picture are from the middle of their places, in fine points. */
  shift: [number, number] = [0, 0];
  /** How each fine point differs from what is around its place, and how bright that is. */
  private readonly detail: Int16Array;
  private readonly around: Float32Array;
  private readonly seen: Uint16Array;
  /** How much the points of a place change, and how strong its edges are. */
  private readonly restless: Float32Array;
  private readonly edges: Float32Array;
  private readonly tiles: Uint16Array;
  /** For each tile: when something in it became something else first and last, without a rest in between. */
  private readonly since: Int32Array;
  private readonly until: Int32Array;
  private time = 0;
  /** For the lines of one field: sums of what is to the left. */
  private readonly sums: Float64Array;
  private readonly across: number;

  constructor(width: number, height: number, step: number) {
    [this.width, this.height, this.step] = [width, height, step];
    const places = width * height;
    this.fineWidth = width * step;
    this.fineHeight = height * step;
    this.coarse = new Uint8ClampedArray(places * 4).fill(255);
    this.fine = new Uint8ClampedArray(places * step * step * 4).fill(255);
    this.still = new Uint8Array(places);
    this.detail = new Int16Array(places * step * step * 3);
    this.around = new Float32Array(places * 3).fill(-1000);
    this.seen = new Uint16Array(places);
    this.restless = new Float32Array(places);
    this.edges = new Float32Array(places);
    this.across = Math.ceil(width / TILE_W);
    this.sums = new Float64Array((width + 1) * (height / 2) * 3);
    this.tiles = new Uint16Array(this.across * Math.ceil(height / TILE_H));
    this.since = new Int32Array(this.tiles.length).fill(-1000);
    this.until = new Int32Array(this.tiles.length).fill(-1000);
  }

  fits(f: Field) {
    return f.width === this.width && f.height === this.height && f.step === this.step;
  }

  /** The fine points as a layer over the coarse picture: to be seen where it stands still. */
  seeThrough() {
    const { width, height, step, fine, fineWidth, still } = this;
    for (let y = 0; y < height * step; y++) {
      const row = Math.floor(y / step) * width;
      for (let x = 0; x < fineWidth; x++) {
        // As in picture.ts: from a third on, more and more.
        fine[(y * fineWidth + x) * 4 + 3] = (still[row + Math.floor(x / step)]! - 89) * 1.54;
      }
    }
    return fine;
  }

  /** `lines`: RGBA, every other line of the coarse picture. */
  add(f: Field, lines: Uint8ClampedArray) {
    const { width, height, step, coarse } = this;
    for (let y = f.first, from = 0; y < height; y += 2, from += width * 4) {
      coarse.set(lines.subarray(from, from + width * 4), y * width * 4);
    }
    const middle = (step - 1) / 2;
    this.shift = [f.right - middle, f.down - middle];
    if (step > 1) {
      this.refine(f, lines);
      this.smoothWhatGoesBy(f);
    }
  }

  private goesBy(tile: number) {
    return this.time - this.until[tile]! <= GOES_BY && this.until[tile]! - this.since[tile]! > GOES_BY;
  }

  /** Every other line of the coarse picture is from the time before. Of a text that goes by, that would be two texts, one
   *  through the other. So there the lines in between are made of the new ones. The fine points are not touched: a text
   *  that stands still beside it stays as it is. */
  private smoothWhatGoesBy(f: Field) {
    const { width, height, across, tiles, since, until, coarse } = this;
    this.time++;
    for (let tile = 0; tile < tiles.length; tile++) {
      if (tiles[tile]! < IS_OTHER) continue;
      if (this.time - until[tile]! > GOES_BY) since[tile] = this.time;
      until[tile] = this.time;
    }
    for (let y = 1 - f.first; y < height; y += 2) {
      const row = Math.floor(y / TILE_H) * across;
      const up = (y > 0 ? y - 1 : y + 1) * width * 4;
      const down = (y < height - 1 ? y + 1 : y - 1) * width * 4;
      for (let n = 0; n < across; n++) {
        // The letters of a line reach into the tiles beside.
        if (!this.goesBy(row + n) && !(n > 0 && this.goesBy(row + n - 1)) && !(n < across - 1 && this.goesBy(row + n + 1))) continue;
        for (let x = n * TILE_W * 4; x < Math.min(width, (n + 1) * TILE_W) * 4; x++) coarse[y * width * 4 + x] = (coarse[up + x]! + coarse[down + x]!) / 2;
      }
    }
  }

  private refine(f: Field, lines: Uint8ClampedArray) {
    const { width, height, step, coarse, fine, detail, around, seen, restless, edges, still, tiles, across, sums } = this;
    const all = (1 << (step * step)) - 1;
    const part = f.down * step + f.right;
    const bit = 1 << part;
    const rows = height / 2;
    tiles.fill(0);
    const wide = (width + 1) * 3;
    for (let row = 0, from = 0; row < rows; row++) {
      for (let x = 0, to = row * wide; x < width; x++, from += 4, to += 3) {
        for (let i = 0; i < 3; i++) sums[to + 3 + i] = sums[to + i]! + lines[from + i]!;
      }
    }
    for (let row = 0; row < rows; row++) {
      const y = 2 * row + f.first;
      const above = Math.max(0, row - 1) * wide;
      const below = Math.min(rows - 1, row + 1) * wide;
      for (let x = 0; x < width; x++) {
        const place = y * width + x;
        const at = (row * width + x) * 4;
        const left = x > 0 ? -4 : 0;
        const right = x < width - 1 ? 4 : 0;
        const was = (place * step * step + part) * 3;
        const known = (seen[place]! & bit) !== 0;
        const sharp = edges[place]!;
        const start = Math.max(0, x - SIDE) * 3;
        const end = Math.min(width, x + SIDE + 1) * 3;
        const count = (end - start) / 3;
        let [far, edge, jump] = [0, 0, 0];
        for (let i = 0; i < 3; i++) {
          const c = at + i;
          const now = lines[c]!;
          const l = lines[c + left]!;
          const r = lines[c + right]!;
          const here = row * wide;
          const mean =
            (sums[here + end + i]! - sums[here + start + i]!) / (2 * count) +
            (sums[above + end + i]! - sums[above + start + i]! + sums[below + end + i]! - sums[below + start + i]!) / (4 * count);
          const before = around[place * 3 + i]!;
          if (before > -999) jump = Math.max(jump, Math.abs(mean - before));
          const light = Math.abs(mean - before) > A_LOT ? mean : before + (mean - before) * NEW;
          around[place * 3 + i] = light;
          const differs = now - light;
          if (known) far = Math.max(far, Math.abs(differs - detail[was + i]!));
          edge = Math.max(edge, Math.abs(now - l), Math.abs(now - r));
          detail[was + i] = differs;
        }
        const strong = Math.max(edge, sharp * 0.93);
        edges[place] = strong;
        const other = known && far > OTHER + strong * OTHER_AT_EDGES;
        // After a real change it is not trusted at once.
        if (known) restless[place] = other ? far : restless[place]! + (far - restless[place]!) * 0.25;
        const tile = Math.floor(y / TILE_H) * across + Math.floor(x / TILE_W);
        if (jump > ANOTHER) tiles[tile]! += 1;
        if (other) {
          seen[place] = 0;
          edges[place] = edge;
          tiles[tile]! += IS_OTHER;
        }
        seen[place]! |= bit;
      }
    }
    for (let y = 0, place = 0; y < height; y++) {
      const tileRow = Math.floor(y / TILE_H) * across;
      const mine = y % 2 === f.first;
      for (let x = 0; x < width; x++, place++) {
        if (tiles[tileRow + Math.floor(x / TILE_W)]! > FEW) {
          seen[place] = mine ? bit : 0;
          restless[place] = 0;
          // The line in between is from the time before: of the old screen.
          if (!mine) {
            const beside = (y > 0 ? place - width : place + width) * 4;
            for (let i = 0; i < 3; i++) coarse[place * 4 + i] = coarse[beside + i]!;
          }
        }
        const quiet = RESTLESS + edges[place]! * RESTLESS_AT_EDGES - restless[place]!;
        still[place] = seen[place] === all ? Math.max(0, Math.min(255, quiet * 85)) : 0;
        if (!mine || !still[place]) continue;
        // The light of this place is new, so all of its points are.
        for (let n = 0; n < step * step; n++) {
          const to = ((y * step + Math.floor(n / step)) * this.fineWidth + x * step + (n % step)) * 4;
          for (let i = 0; i < 3; i++) fine[to + i] = around[place * 3 + i]! + detail[(place * step * step + n) * 3 + i]!;
        }
      }
    }
  }
}
