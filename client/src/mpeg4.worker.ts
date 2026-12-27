/** Decodes the PS3's large pictures beside the page, so that the page stays quick. */
import { Mpeg4, toColours } from "./mpeg4";

/** `data`: what a packet has. `used`: a picture that was shown; its memory is good for another one. */
export type ToWorker = { data: Uint8Array<ArrayBuffer>; used?: undefined } | { used: ArrayBuffer; data?: undefined };
export interface FromWorker {
  width: number;
  height: number;
  pixels: ArrayBuffer;
}

const decoder = new Mpeg4();
const waiting: Uint8Array<ArrayBuffer>[] = [];
const memory: ArrayBuffer[] = [];
const post = (picture: FromWorker) => postMessage(picture, { transfer: [picture.pixels] });

function work() {
  let shown = null;
  // Each picture is made from the one before, so all are decoded; but when several wait, only the last is shown.
  for (const data of waiting.splice(0)) {
    try {
      shown = decoder.decode(data) ?? shown;
    } catch {
      // Damaged: it goes on with the next whole picture, within a second.
    }
  }
  if (!shown) return;
  const size = shown.width * shown.height * 4;
  let pixels = memory.pop();
  if (pixels?.byteLength !== size) pixels = new ArrayBuffer(size);
  toColours(shown, new Uint8ClampedArray(pixels));
  post({ width: shown.width, height: shown.height, pixels });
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
