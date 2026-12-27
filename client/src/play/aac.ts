/** The PS3's sound where the browser has no AudioDecoder: at a plain http address, say of a PS3Upload that runs on a server in the
 *  house. `decodeAudioData` is there everywhere, but knows only whole files. So it gets a few pieces at a time, and before them the
 *  last ones once more: a decoder needs what came before, and what Safari leaves out at the beginning is then from those.
 *  Measured with a tone in Chrome, Firefox and Safari's engine: no step where two parts meet; with 2 before it Safari has one. */
export const PIECE = 1024;
const TOGETHER = 4;
const BEFORE = 3;

/** A piece with the header that lets it be read as a file: AAC-LC, 48 kHz, two channels. */
export function withHeader(data: Uint8Array): Uint8Array {
  if (data[0] === 0xff && (data[1]! & 0xf6) === 0xf0) return data;
  const n = data.length + 7;
  const all = new Uint8Array(n);
  all.set([0xff, 0xf1, 0x4c, 0x80 | (n >> 11), (n >> 3) & 255, ((n & 7) << 5) | 31, 0xfc]);
  all.set(data, 7);
  return all;
}

type Decode = (file: ArrayBuffer) => Promise<Pick<AudioBuffer, "numberOfChannels" | "length" | "getChannelData">>;

export class PlainAac {
  private pieces: Uint8Array[] = [];
  private fresh = 0;
  private queue = Promise.resolve();

  constructor(
    private readonly decode: Decode,
    private readonly out: (planes: Float32Array<ArrayBuffer>[]) => void,
  ) {}

  take(data: Uint8Array) {
    this.pieces.push(withHeader(data));
    if (++this.fresh < TOGETHER) return;
    const some = this.pieces.slice(-(TOGETHER + BEFORE));
    this.pieces = this.pieces.slice(-BEFORE);
    this.fresh = 0;
    const file = new Uint8Array(some.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of some) {
      file.set(p, at);
      at += p.length;
    }
    const decoding = this.decode(file.buffer);
    // One after the other, whichever is ready first. A damaged one is left out.
    this.queue = this.queue.then(async () => {
      const sound = await decoding;
      const from = Math.max(0, sound.length - TOGETHER * PIECE);
      this.out(Array.from({ length: Math.min(2, sound.numberOfChannels) }, (_, c) => sound.getChannelData(c).slice(from)));
    }).catch(() => undefined);
  }
}
