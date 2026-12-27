import { expect, test } from "vitest";
import { PIECE, PlainAac, withHeader } from "./aac";

test("a bare piece gets a header, with its length in it", () => {
  const all = withHeader(new Uint8Array(300).fill(7));
  expect([all.length, all[0], all[1]! & 0xf6]).toEqual([307, 0xff, 0xf0]);
  expect(((all[3]! & 3) << 11) | (all[4]! << 3) | (all[5]! >> 5)).toBe(307);
  expect((all[2]! >> 2) & 15).toBe(3); // 48 kHz
  expect(withHeader(all)).toBe(all);
});

test("every piece is heard once, in order, also when a later part is decoded sooner", async () => {
  const heard: number[] = [];
  const files: number[][] = [];
  const decode = async (file: ArrayBuffer) => {
    // Each piece is its number, 8 bytes with the header; Safari leaves out some of the beginning.
    const numbers = [...new Uint8Array(file)].filter((_, i) => i % 8 === 7);
    files.push(numbers);
    await new Promise((r) => setTimeout(r, files.length === 1 ? 20 : 1));
    const samples = Float32Array.from(numbers.flatMap((n) => Array<number>(PIECE).fill(n))).slice(2112);
    return { numberOfChannels: 2, length: samples.length, getChannelData: () => samples };
  };
  const aac = new PlainAac(decode, ([left]) => heard.push(...[0, 1, 2, 3].map((n) => left![n * PIECE]!)));
  for (let n = 1; n <= 16; n++) aac.take(Uint8Array.of(n));
  await new Promise((r) => setTimeout(r, 60));
  // Of the very first ones there is nothing before.
  expect(heard.slice(4)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  expect(files[2]).toEqual([6, 7, 8, 9, 10, 11, 12]);
});
