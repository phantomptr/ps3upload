import { expect, test } from "vitest";
import file from "./fixtures/moving.m4v?inline";
import { Mpeg4, type Planes, toColours } from "./mpeg4";

/** A made-up film, 96 x 64: turned further with each picture, so that parts come from outside of it and move by
 *  themselves; the first and the tenth are whole ones. Compared with another decoder point by point, no point is off by more than 2. */
const film = Uint8Array.from(atob(file.split(",")[1]!), (c) => c.charCodeAt(0));
const SUMS = [2463822724, 3943847568, 38833504, 1791906299, 1515548729, 3826308866, 1307932025, 589426913, 889109004, 2085841211, 450472153, 4207338104];
const pictures = () => {
  const starts = [...film.keys()].filter((i) => film[i] === 0 && film[i + 1] === 0 && film[i + 2] === 1 && film[i + 3] === 0xb6);
  return starts.map((_, n) => film.slice(n ? starts[n] : 0, starts[n + 1]));
};
const sum = ({ y, u, v }: Planes) => [y, u, v].reduce((all, plane) => plane.reduce((s, point) => (Math.imul(s, 31) + point) | 0, all), 7) >>> 0;

test("a film", () => {
  const decoder = new Mpeg4();
  const seen = pictures().map((p) => decoder.decode(p)!);
  expect(seen).toHaveLength(12);
  expect([seen[0]!.width, seen[0]!.height, seen[0]!.u.length]).toEqual([96, 64, 48 * 32]);
  const again = new Mpeg4();
  expect(pictures().map((p) => sum(again.decode(p)!))).toEqual(SUMS);
});

test("damage ends with the next whole picture", () => {
  const all = pictures();
  for (let seed = 1; seed < 60; seed++) {
    const decoder = new Mpeg4();
    decoder.decode(all[0]!);
    for (let n = 1; n < 9; n++) {
      const p = all[n]!.slice(0, seed % 3 ? undefined : seed * 7);
      p[6 + ((seed * 131 * n) % (p.length - 6))]! ^= seed;
      try {
        decoder.decode(p);
      } catch {
        // It says so, and shows nothing until then.
      }
    }
    expect(sum(decoder.decode(all[9]!)!)).toBe(SUMS[9]);
    expect(sum(decoder.decode(all[10]!)!)).toBe(SUMS[10]);
  }
  // Nothing to begin with.
  const decoder = new Mpeg4();
  expect(decoder.decode(all[1]!)).toBeNull();
  expect(decoder.decode(new Uint8Array([0, 0, 1]))).toBeNull();
});

test("what the PS3 says about its pictures", () => {
  // The start of what a real one sent on 2026-12-27; the picture breaks off here, but not because of its settings.
  const start = "000001b0b4000001b50d0f00000100000001200606e000261aa017e001fd554f53051b043c1463000001b300100700" + "0001b610000c1a3b7dfc6db7f1";
  expect(() => new Mpeg4().decode(Uint8Array.from(start.match(/../g)!, (b) => parseInt(b, 16)))).toThrow(/breaks off|does not exist/);
});

test("colours", () => {
  const plain = (y: number, u: number, v: number) => {
    const out = new Uint8ClampedArray(4 * 4 * 4);
    toColours({ width: 4, height: 4, y: new Uint8ClampedArray(16).fill(y), u: new Uint8ClampedArray(4).fill(u), v: new Uint8ClampedArray(4).fill(v) }, out);
    expect(new Set(out).size).toBeLessThanOrEqual(4);
    return [...out.slice(0, 4)];
  };
  expect(plain(16, 128, 128)).toEqual([0, 0, 0, 255]);
  expect(plain(235, 128, 128)).toEqual([255, 255, 255, 255]);
  expect(plain(81, 90, 240)).toEqual([254, 0, 0, 255]);
});
