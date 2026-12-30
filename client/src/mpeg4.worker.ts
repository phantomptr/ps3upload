/** Decodes the PS3's large pictures beside the page, so that the page stays quick. */
import { Mpeg4, toColours } from "./mpeg4";
import type { Moves } from "./picture";

/** `data`: what a packet has. `used`: a picture that was shown; its memory is good for another one. */
export type ToWorker = ({ data: Uint8Array<ArrayBuffer>; used?: undefined } & When) | { used: ArrayBuffer; data?: undefined };
/** `clock`: the PS3's, in ms. `fresh`: the first one of a new session. */
interface When {
  clock: number;
  whole: boolean;
  fresh: boolean;
}
export type FromWorker =
  | ({ width: number; height: number; pixels: ArrayBuffer; /** Since the picture that was handed out before. */ moves: Moves | null; /** Milliseconds to decode it. */ took: number } & When)
  /** A picture that cannot be decoded: after some time the PS3 sends them so, until a new session. */
  | { damaged: true };

const decoder = new Mpeg4();
const waiting: (When & { data: Uint8Array<ArrayBuffer> })[] = [];
const memory: ArrayBuffer[] = [];
/** Older than the newest one that waits by so many ms: nobody will see it. */
const TOO_OLD = 300;
/** Milliseconds for one picture on this device, about. A slow one hands out only the last of several. */
let usual = 10;
const SLOW = 25;

function work() {
  const all = waiting.splice(0);
  const newest = all.at(-1)!.clock;
  let [pictures, fresh] = [0, false];
  let start = performance.now();
  // Each picture is made from the one before, so all are decoded.
  for (const [n, { data, ...when }] of all.entries()) {
    fresh ||= when.fresh;
    let shown = null;
    try {
      shown = decoder.decode(data);
    } catch {
      // It goes on with the next whole picture that is good.
      postMessage({ damaged: true } satisfies FromWorker);
    }
    if (!shown) continue;
    pictures += 1;
    if (n < all.length - 1 && (usual > SLOW || newest - when.clock > TOO_OLD)) continue;
    const size = shown.width * shown.height * 4;
    let pixels = memory.pop();
    if (pixels?.byteLength !== size) pixels = new ArrayBuffer(size);
    toColours(shown, new Uint8ClampedArray(pixels));
    const took = performance.now() - start;
    usual += (took / pictures - usual) * 0.1;
    const picture = { width: shown.width, height: shown.height, pixels, moves: pictures === 1 ? decoder.motion() : null, took, ...when, fresh };
    postMessage(picture satisfies FromWorker, { transfer: [pixels] });
    [pictures, fresh, start] = [0, false, performance.now()];
  }
  // For the one that comes next.
  if (fresh) pending = true;
}
let pending = false;

// Not at once: what came meanwhile is read first.
const later = new MessageChannel();
later.port1.onmessage = work;
onmessage = ({ data: it }: MessageEvent<ToWorker>) => {
  if (it.used) {
    if (memory.length < 6) memory.push(it.used);
    return;
  }
  if (!it.data) return;
  if (waiting.push({ ...it, fresh: it.fresh || pending }) === 1) later.port2.postMessage(null);
  pending = false;
};
