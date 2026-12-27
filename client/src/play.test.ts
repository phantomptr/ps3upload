import { expect, test } from "vitest";
import { KEYS, padState } from "./pad";
import { aacConfig, avcConfig, readMenu, readPacket } from "./stream";

const rest = [128, 128, 128, 128];

test("buttons", () => {
  expect([...padState([], null)]).toEqual([0, 0, 0, ...rest]);
  expect([...padState(["up", "start", "cross", "ps"], null)]).toEqual([0x18, 0x40, 1, ...rest]);
  // Every bit is used once, and every key is a button.
  const all = padState(["select", "l3", "r3", "start", "up", "right", "down", "left", "l2", "r2", "l1", "r1", "triangle", "circle", "cross", "square"], null);
  expect([...all.slice(0, 3)]).toEqual([255, 255, 0]);
  for (const button of Object.values(KEYS)) {
    expect(padState([button], null).slice(0, 3).some((b) => b > 0)).toBe(true);
  }
});

test("a controller", () => {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0 || i === 12 }));
  expect([...padState(["left"], { buttons, axes: [-1, 1, 0.05, 0.5] })]).toEqual([0x90, 0x40, 0, 0, 255, 128, 192]);
  expect([...padState([], { buttons: [], axes: [] })]).toEqual([0, 0, 0, ...rest]);
});

test("packets", () => {
  const raw = (...b: number[]) => new Uint8Array(b).buffer;
  expect(readPacket(raw(2, 0, 1, 0x5f, 0x90, 7, 8))).toEqual({ kind: "whole", time: 1_000_000, data: new Uint8Array([7, 8]) });
  expect([5, 6].map((kind) => readPacket(raw(kind, 0, 0, 0, 0, 1))!.kind)).toEqual(["large", "large"]);
  expect(readPacket(raw(4, 0, 0, 0, 0, 1))).toBeNull();
  expect(readPacket(raw(9, 0, 0, 0, 0, 1))).toBeNull();
  expect(readPacket(raw(1))).toBeNull();
});

test("what the decoders need to know", () => {
  const sps = (hex: string) => avcConfig(Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16)));
  expect(sps("000001674d4015eca0f0477fe0022003c2000003000200000300641e2c5b2c00")).toEqual({ codec: "avc1.4d4015", codedWidth: 480, codedHeight: 272 });
  expect(sps("0000016742c00dd90171bbff000d00171000000300100000030320f142a48000")).toEqual({ codec: "avc1.42c00d", codedWidth: 368, codedHeight: 208 });
  expect(sps("000001674d401feca02802ddff80048008080000030008000003019078c18cb000")).toEqual({ codec: "avc1.4d401f", codedWidth: 1280, codedHeight: 720 });
  // Cut off: no size, and no endless loop.
  expect(sps("000000016742e0159a")).toEqual({ codec: "avc1.42e015" });
  expect(sps("00000001674d40150000000000000000")).toEqual({ codec: "avc1.4d4015" });
  expect(sps("000000016501020304")).toBeNull();
  expect(aacConfig(new Uint8Array([0xff, 0xf1, 0x4c])).description).toBeUndefined();
  expect(aacConfig(new Uint8Array([0x21, 0x10])).description).toBeDefined();
});

test("the menu's picture", async () => {
  const raw = new Uint8Array([4, 0, 2, 0, 4, 1, 3, 2, 0, 0xff, 0xd8, 0xff, 0xd9]).buffer;
  const menu = readMenu(raw)!;
  expect([menu.width, menu.height, menu.first, menu.step, menu.right, menu.down, menu.jpeg.type]).toEqual([2, 4, 1, 3, 2, 0, "image/jpeg"]);
  expect([...new Uint8Array(await menu.jpeg.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
  expect(readMenu(new Uint8Array([4, 0, 0, 0, 0]).buffer)!.width).toBe(0);
  // Cut off, or something else.
  expect(readMenu(raw.slice(0, 4))).toBeNull();
  expect(readMenu(new Uint8Array([3, 0, 0, 0, 0, 1]).buffer)).toBeNull();
});
