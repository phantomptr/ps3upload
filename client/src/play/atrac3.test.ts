import { expect, test } from "vitest";
import theirs from "../fixtures/made-up.at3.f32?inline";
import file from "../fixtures/made-up.at3?inline";
import { Atrac3 } from "./atrac3";

/** Twelve made-up packets with everything in them: all seven tables, single tones, changes of loudness. Every 61st sample of what
 *  FFmpeg makes of them; with 400 such packets no sample was off by more than 0.0000003. */
const bytes = (url: string) => Uint8Array.from(atob(url.split(",")[1]!), (c) => c.charCodeAt(0));
const packets = bytes(file);

test("the same as another decoder", () => {
  const want = new Float32Array(bytes(theirs).buffer);
  const decoder = new Atrac3();
  let n = 0;
  for (let at = 0; at < packets.length; at += 384) {
    const [left, right] = decoder.decode(packets.subarray(at, at + 384));
    for (let i = 0; i < 2048; i++, n++) if (n % 61 === 0) expect(Math.abs((i % 2 ? right! : left!)[i >> 1]! - want[n / 61]!)).toBeLessThan(1e-5);
  }
  expect(n).toBe(12 * 2048);
});

test("a damaged packet is told, and the next one plays", () => {
  const decoder = new Atrac3();
  for (const wrong of [new Uint8Array(384), new Uint8Array(384).fill(0xa3), packets.slice(0, 20), new Uint8Array(0)]) expect(() => decoder.decode(wrong)).toThrow();
  expect(decoder.decode(packets.subarray(0, 384))[0]).toHaveLength(1024);
});
