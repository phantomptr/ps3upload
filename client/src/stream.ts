/** What the engine sends to the Play screen (engine: play.rs), and how to decode it. */
import { type Field, MenuPicture } from "./menu";
import type { FromWorker, ToWorker } from "./mpeg4.worker";
import { Atrac3 } from "./play/atrac3";
import { type Look, Screen, type Size } from "./picture";
import { Sound, type SoundWish } from "./play/sound";

export interface Packet {
  kind: "part" | "whole" | "sound" | "atrac3" | "large";
  /** Microseconds; the PS3 counts in 1/90000 s. */
  time: number;
  /** A picture that needs no other one before it. */
  alone: boolean;
  data: Uint8Array<ArrayBuffer>;
}

export function readPacket(raw: ArrayBuffer): Packet | null {
  if (raw.byteLength < 6) return null;
  const view = new DataView(raw);
  // 4 is the menu's picture, for readMenu.
  const kind = ([null, "part", "whole", "sound", null, "large", "large", "atrac3"] as const)[view.getUint8(0)];
  if (!kind) return null;
  const time = Math.round((view.getUint32(1) * 100) / 9);
  return { kind, time, alone: [2, 6].includes(view.getUint8(0)), data: new Uint8Array(raw, 5) };
}

export interface Menu extends Field {
  /** These lines: half of the height. */
  jpeg: Blob;
}

/** A picture of the menu, which the plugin read out of the PS3's video memory. */
export function readMenu(raw: ArrayBuffer): Menu | null {
  if (raw.byteLength < 5) return null;
  const view = new DataView(raw);
  if (view.getUint8(0) !== 4) return null;
  const [width, height] = [view.getUint16(1), view.getUint16(3)];
  const at = (n: number) => (n < raw.byteLength ? view.getUint8(n) : 0);
  const [first, step, right, down] = [at(5) & 1, at(6), at(7), at(8)];
  // Nothing outside of the picture, whatever comes.
  if (width && (step < 1 || step > 4 || right >= step || down >= step)) return null;
  return { width, height, first, step, right, down, jpeg: new Blob([new Uint8Array(raw, Math.min(9, raw.byteLength))], { type: "image/jpeg" }) };
}

/** What a decoder needs to know, from the settings (SPS) in H.264 data with start codes. Not told the size, Android
 *  takes 1280 x 720, and the picture sits in a corner of that. */
export function avcConfig(data: Uint8Array): VideoDecoderConfig | null {
  for (let i = 0; i + 6 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3]! & 31) === 7) {
      const hex = [...data.subarray(i + 4, i + 7)].map((b) => b.toString(16).padStart(2, "0"));
      const codec = `avc1.${hex.join("")}`;
      const size = avcSize(data.subarray(i + 4, i + 4 + 256));
      return size ? { codec, codedWidth: size[0], codedHeight: size[1] } : { codec };
    }
  }
  return null;
}

/** Width and height, before anything is cut off at the edges. Null for the profiles with colours of their own, which
 *  the PS3 does not send, and for damaged data. */
function avcSize(raw: Uint8Array): [number, number] | null {
  if (![66, 77, 88].includes(raw[0]!)) return null;
  // Every third byte of 0, 0, 3 is only there so that nothing looks like a start code.
  const sps = raw.filter((b, i) => !(b === 3 && raw[i - 1] === 0 && raw[i - 2] === 0));
  let at = 24;
  const bit = () => (sps[at >> 3]! >> (7 - (at++ & 7))) & 1;
  const number = () => {
    let zeros = 0;
    while (at < sps.length * 8 && !bit()) zeros++;
    let value = 1;
    for (let i = 0; i < zeros && i < 24; i++) value = value * 2 + bit();
    return value - 1;
  };
  number(); // its own number
  number(); // of pictures, for counting
  const order = number();
  if (order === 0) number();
  else if (order === 1) {
    bit();
    number();
    number();
    for (let n = number(); n > 0 && at < sps.length * 8; n--) number();
  }
  number(); // pictures to refer to
  bit();
  const width = (number() + 1) * 16;
  const rows = number() + 1;
  const height = rows * 16 * (bit() ? 1 : 2);
  return at <= sps.length * 8 && width <= 1920 && height <= 1088 ? [width, height] : null;
}

/** AAC comes with a header of its own (ADTS) or bare; bare needs the settings from here. */
export function aacConfig(data: Uint8Array): AudioDecoderConfig {
  const base = { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2 };
  const adts = data[0] === 0xff && (data[1]! & 0xf6) === 0xf0;
  return adts ? base : { ...base, description: new Uint8Array([0x11, 0x90]) };
}

/** Bytes of ATRAC3 that belong together. */
const OLD_PACKET = 384;

/** Shows the picture in `host` and plays the sound. */
export class Player {
  private video: VideoDecoder | null = null;
  /** For the large pictures, which no browser plays. */
  private large: Worker | null = null;
  /** The next large picture is the first one of a new session. */
  private fresh = true;
  private audio: AudioDecoder | null = null;
  /** For the sound of some games, which no browser plays. */
  private old: Atrac3 | null = null;
  private sound: Sound | null = null;
  /** For the statistics: what came, since the last look. */
  private came = { pictures: 0, bytes: 0, decoding: 0, kind: "" };
  private stopped = false;
  private menu: MenuPicture | null = null;
  private waiting: Menu[] = [];
  private drawing = false;
  private readonly screen: Screen;
  /** Turns a JPEG into numbers. */
  private reader: CanvasRenderingContext2D | null = null;
  private size: Size = { w: 0, h: 0 };
  /** Only while the Play screen needs to check a startup notice. Pixels belong to the worker. */
  inspectFrame?: (pixels: Uint8ClampedArray, width: number, height: number) => void;
  private lastPicture = 0;
  private checkPicture?: ReturnType<typeof setTimeout>;
  /** Pictures shown so far, also those of our own. */
  get shown() {
    return this.screen.drawn;
  }

  constructor(
    host: HTMLElement,
    /** The first picture, changes of size, and null when only sound or no packets arrive. */
    private readonly onSize: (size: Size | null) => void,
    /** The pictures are damaged from now on, until the engine starts another session. */
    private readonly onDamaged: () => void = () => {},
    /** The browser keeps the sound back until somebody touches the page. */
    onBlocked: (blocked: boolean) => void = () => {},
    /** The PS3 sends the small pictures only, and this browser does not decode those (at a plain http address). */
    private readonly onUnable: () => void = () => {},
  ) {
    this.screen = new Screen(host);
    this.sound = new Sound(onBlocked);
  }

  /** Into another place on the page. */
  into(host: HTMLElement) {
    this.screen.into(host);
  }
  /** Its width for a height of 1, as it is seen. */
  get shape() {
    return this.screen.shape;
  }
  private readonly watching = new Set<() => void>();
  /** After each picture that was drawn, until the answer is called. */
  onDrawn(then: () => void): () => void {
    this.watching.add(then);
    this.screen.onDrawn = () => this.watching.forEach((one) => one());
    return () => {
      this.watching.delete(then);
      if (!this.watching.size) this.screen.onDrawn = null;
    };
  }
  get heard() {
    return this.sound;
  }

  /** What came since the last time this was asked. */
  counted() {
    const { came } = this;
    this.came = { ...came, pictures: 0, bytes: 0, decoding: 0 };
    return { ...came, size: this.size, sound: this.sound?.stats ?? null };
  }

  get canvas() {
    return this.screen.canvas;
  }
  /** Whether this device manages the best way of making the picture larger. */
  get smart() {
    return this.screen.smart;
  }
  /** Whether the picture is shown as it comes, whatever was chosen. */
  get plain() {
    return this.screen.plain;
  }
  setLook(look: Look) {
    this.screen.look = look;
  }

  private paint(picture: VideoFrame | ImageData, w: number, h: number, menu?: MenuPicture) {
    this.screen.show(picture, { w, h }, menu);
    this.sized(w, h);
  }

  private sized(w: number, h: number) {
    this.lastPicture = performance.now();
    if (this.checkPicture === undefined) this.checkPicture = setTimeout(this.checkVideo, 3000);
    if (this.size.w !== w || this.size.h !== h) this.onSize((this.size = { w, h }));
  }

  // A PS3 may keep sending sound after the menu disappears. Only a decoded frame
  // can end the wait, even when the game has the same resolution as the menu.
  private checkVideo = () => {
    const left = 3000 - (performance.now() - this.lastPicture);
    if (left > 0) {
      this.checkPicture = setTimeout(this.checkVideo, left);
      return;
    }
    this.checkPicture = undefined;
    this.size = { w: 0, h: 0 };
    this.onSize(null);
  };

  setSound(wish: SoundWish) {
    this.sound?.set(wish);
  }
  /** From a press: now the browser lets it be heard. */
  wake() {
    this.sound?.wake();
  }

  take(p: Packet) {
    if (this.stopped) return;
    this.came.bytes += p.data.length;
    if (p.kind === "sound") return this.takeSound(p);
    if (p.kind === "atrac3") return this.takeOld(p);
    this.came.pictures += 1;
    if (p.kind === "large") this.takeLarge(p);
    else this.takePicture(p);
  }

  /** The menu's picture: no decoder, no sound. */
  async show(menu: Menu) {
    if (menu.width === 0) return;
    this.came = { ...this.came, pictures: this.came.pictures + 1, bytes: this.came.bytes + menu.jpeg.size, kind: "JPEG" };
    this.waiting.push(menu);
    if (this.drawing) return;
    this.drawing = true;
    // One after the other. When this device is slow, some are left out: the next ones have the same points again.
    while (this.waiting.length > 0 && !this.stopped) {
      // Pairs, for both halves of one; and unevenly, or it could be the same points that are missing every time.
      if (this.waiting.length > 4) this.waiting.splice(0, 2 * Math.floor(Math.random() * ((this.waiting.length >> 1) + 1)));
      const field = this.waiting.shift()!;
      const lines = await createImageBitmap(field.jpeg).catch(() => null);
      if (lines && !this.stopped && lines.width === field.width && lines.height === field.height / 2) {
        this.reader ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const g = this.reader;
        if (g) {
          if (g.canvas.width !== lines.width || g.canvas.height !== lines.height) [g.canvas.width, g.canvas.height] = [lines.width, lines.height];
          g.drawImage(lines, 0, 0);
          if (!this.menu?.fits(field)) this.menu = new MenuPicture(field.width, field.height, field.step);
          this.menu.add(field, g.getImageData(0, 0, lines.width, lines.height).data);
          this.paint(new ImageData(this.menu.coarse, field.width, field.height), field.width, field.height, this.menu);
        }
      }
      lines?.close();
    }
    this.drawing = false;
  }

  /** What is held on the controller changed. */
  pressed(held: boolean) {
    this.screen.flow.press(performance.now(), held);
  }

  /** The PS3 starts anew: wait for the next whole picture. */
  reset() {
    this.fresh = true;
    if (this.video?.state !== "closed") this.video?.close();
    this.video = null;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.checkPicture);
    this.reset();
    this.large?.terminate();
    this.large = null;
    this.screen.remove();
    if (this.audio?.state !== "closed") this.audio?.close();
    this.audio = null;
    this.old = null;
    this.sound?.close();
    this.sound = null;
  }

  private takeLarge({ data, time, alone }: Packet) {
    if (!this.large) {
      const worker = new Worker(new URL("./mpeg4.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (this.stopped) return;
        if ("damaged" in data) return this.onDamaged();
        const { width: w, height: h, pixels, moves, clock, whole, fresh } = data;
        this.came.decoding += data.took;
        this.came.kind = "MPEG-4";
        const used = () => !this.stopped && worker.postMessage({ used: pixels } satisfies ToWorker, [pixels]);
        const rgba = new Uint8ClampedArray(pixels);
        this.inspectFrame?.(rgba, w, h);
        this.screen.film({ picture: new ImageData(rgba, w, h), size: { w, h }, moves, used }, clock, whole, fresh);
        this.sized(w, h);
      };
      this.large = worker;
    }
    // A packet is a view of a message that nobody else needs.
    this.large.postMessage({ data, clock: time / 1000, whole: alone, fresh: this.fresh } satisfies ToWorker, [data.buffer]);
    this.fresh = false;
  }

  private takePicture({ kind, time, data }: Packet) {
    if (typeof VideoDecoder === "undefined") return this.onUnable();
    if (!this.video) {
      const config = kind === "whole" ? avcConfig(data) : null;
      if (!config) return;
      const decoder = new VideoDecoder({
        output: (frame) => {
          this.came.kind = "H.264";
          if (!this.stopped) this.paint(frame, frame.displayWidth, frame.displayHeight);
          frame.close();
        },
        // Damaged data: it goes on with the next whole picture.
        error: () => {
          if (this.video === decoder) this.video = null;
        },
      });
      decoder.configure({ ...config, optimizeForLatency: true });
      this.video = decoder;
    }
    this.video.decode(
      new EncodedVideoChunk({ type: kind === "whole" ? "key" : "delta", timestamp: time, data }),
    );
  }

  private takeOld({ data }: Packet) {
    const decoder = (this.old ??= new Atrac3());
    for (let at = 0; at < data.length; at += OLD_PACKET) {
      try {
        this.sound?.samples(decoder.decode(data.subarray(at, at + OLD_PACKET)));
      } catch {
        // A damaged one: the next is good again.
      }
    }
  }

  private takeSound({ time, data }: Packet) {
    if (!this.sound) return;
    if (typeof AudioDecoder === "undefined") return this.sound.decode(data);
    if (!this.audio) {
      const decoder = new AudioDecoder({
        output: (sound) => (this.sound ? this.sound.play(sound) : sound.close()),
        error: () => {
          if (this.audio === decoder) this.audio = null;
        },
      });
      decoder.configure(aacConfig(data));
      this.audio = decoder;
    }
    this.audio.decode(new EncodedAudioChunk({ type: "key", timestamp: time, data }));
  }
}
