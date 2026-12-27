/** Decodes the PS3's large pictures beside the page, so that the page stays quick. */
import { Mpeg4, toColours } from "./mpeg4";
import type { Moves } from "./picture";

/** `data`: what a packet has. `used`: a picture that was shown; its memory is good for another one. */
export type ToWorker = { data: Uint8Array<ArrayBuffer>; used?: undefined } | { used: ArrayBuffer; data?: undefined };
export type FromWorker =
  | { width: number; height: number; pixels: ArrayBuffer; /** Since the picture that was handed out before. */ moves: Moves | null; /** Milliseconds to decode it. */ took: number }
  /** A picture that cannot be decoded: after some time the PS3 sends them so, until a new session. */
  | { damaged: true };

const decoder = new Mpeg4();
const waiting: Uint8Array<ArrayBuffer>[] = [];
const memory: ArrayBuffer[] = [];

function work() {
  let shown = null;
  let pictures = 0;
  const start = performance.now();
  // Each picture is made from the one before, so all are decoded; but when several wait, only the last is shown.
  for (const data of waiting.splice(0)) {
    try {
      const next = decoder.decode(data);
      if (next) [shown, pictures] = [next, pictures + 1];
    } catch {
      // It goes on with the next whole picture that is good.
      postMessage({ damaged: true } satisfies FromWorker);
    }
  }
  if (!shown) return;
  const size = shown.width * shown.height * 4;
  let pixels = memory.pop();
  if (pixels?.byteLength !== size) pixels = new ArrayBuffer(size);
  toColours(shown, new Uint8ClampedArray(pixels));
  const picture = { width: shown.width, height: shown.height, pixels, moves: pictures === 1 ? decoder.motion() : null, took: performance.now() - start };
  postMessage(picture satisfies FromWorker, { transfer: [pixels] });
}

// Not at once: what came meanwhile is read first.
const later = new MessageChannel();
later.port1.onmessage = work;
onmessage = ({ data: { data, used } }: MessageEvent<ToWorker>) => {
  if (used) {
    if (memory.length < 3) memory.push(used);
    return;
  }
  if (waiting.push(data) === 1) later.port2.postMessage(null);
};
