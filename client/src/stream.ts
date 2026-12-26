/** What the engine sends to the Play screen (engine: play.rs), and how to decode it. */

export interface Packet {
  kind: "part" | "whole" | "sound";
  /** Microseconds; the PS3 counts in 1/90000 s. */
  time: number;
  data: Uint8Array<ArrayBuffer>;
}

export function readPacket(raw: ArrayBuffer): Packet | null {
  if (raw.byteLength < 6) return null;
  const view = new DataView(raw);
  const kind = ([null, "part", "whole", "sound"] as const)[view.getUint8(0)];
  if (!kind) return null;
  const time = Math.round((view.getUint32(1) * 100) / 9);
  return { kind, time, data: new Uint8Array(raw, 5) };
}

export interface Menu {
  /** 0: a game has the screen. */
  width: number;
  height: number;
  /** It has the even (0) or the odd (1) lines. */
  first: number;
  /** These lines: half of the height. */
  jpeg: Blob;
}

/** A picture of the menu, which the plugin read out of the PS3's video memory. */
export function readMenu(raw: ArrayBuffer): Menu | null {
  if (raw.byteLength < 5) return null;
  const view = new DataView(raw);
  if (view.getUint8(0) !== 4) return null;
  const [width, height] = [view.getUint16(1), view.getUint16(3)];
  const first = raw.byteLength > 5 ? view.getUint8(5) : 0;
  return { width, height, first, jpeg: new Blob([new Uint8Array(raw, Math.min(6, raw.byteLength))], { type: "image/jpeg" }) };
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

/** Shows the picture on a canvas and plays the sound. `needWhole` until a picture that stands alone. */
export class Player {
  private video: VideoDecoder | null = null;
  private audio: AudioDecoder | null = null;
  private sound: AudioContext | null = null;
  private volume: GainNode | null = null;
  private soundAt = 0;
  private stopped = false;
  private menu: Menu | null = null;
  private drawing = false;
  /** Pictures shown so far. */
  shown = 0;

  static works(): boolean {
    return typeof VideoDecoder !== "undefined";
  }

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onFirst: () => void,
  ) {
    // Made while the click that started it still counts, or the browser keeps it silent.
    if (typeof AudioDecoder !== "undefined") {
      this.sound = new AudioContext({ sampleRate: 48000 });
      this.volume = this.sound.createGain();
      this.volume.connect(this.sound.destination);
    }
  }

  /** 0 to 1. The ear hears the square of it as even steps. */
  setVolume(to: number) {
    if (this.volume) this.volume.gain.value = to * to;
  }

  take(p: Packet) {
    if (this.stopped) return;
    if (p.kind === "sound") this.takeSound(p);
    else this.takePicture(p);
  }

  /** The menu's picture: no decoder, no sound. */
  async show(menu: Menu) {
    this.menu = menu.width > 0 ? menu : null;
    if (this.drawing) return;
    this.drawing = true;
    // One after the other; when this device is slow, only the newest.
    while (this.menu && !this.stopped) {
      const { width, height, first, jpeg } = this.menu;
      this.menu = null;
      const picture = await createImageBitmap(jpeg).catch(() => null);
      if (picture && !this.stopped) {
        const { canvas } = this;
        const g = canvas.getContext("2d");
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          g?.drawImage(picture, 0, 0, width, height); // the other lines are not here yet
        }
        for (let y = 0; 2 * y + first < height; y++) {
          g?.drawImage(picture, 0, y, width, 1, 0, 2 * y + first, width, 1);
        }
        this.shown += 1;
        this.onFirst();
      }
      picture?.close();
    }
    this.drawing = false;
  }

  /** The PS3 starts anew: wait for the next whole picture. */
  reset() {
    if (this.video?.state !== "closed") this.video?.close();
    this.video = null;
  }

  stop() {
    this.stopped = true;
    this.reset();
    if (this.audio?.state !== "closed") this.audio?.close();
    this.audio = null;
    void this.sound?.close();
    this.sound = null;
  }

  private takePicture({ kind, time, data }: Packet) {
    if (!this.video) {
      const config = kind === "whole" ? avcConfig(data) : null;
      if (!config) return;
      const g = this.canvas.getContext("2d");
      const decoder = new VideoDecoder({
        output: (frame) => {
          if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
            this.canvas.width = frame.displayWidth;
            this.canvas.height = frame.displayHeight;
          }
          g?.drawImage(frame, 0, 0);
          frame.close();
          this.shown += 1;
          this.onFirst();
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

  private takeSound({ time, data }: Packet) {
    if (!this.sound) return;
    if (!this.audio) {
      const decoder = new AudioDecoder({
        output: (sound) => this.play(sound),
        error: () => {
          if (this.audio === decoder) this.audio = null;
        },
      });
      decoder.configure(aacConfig(data));
      this.audio = decoder;
    }
    this.audio.decode(new EncodedAudioChunk({ type: "key", timestamp: time, data }));
  }

  private play(sound: AudioData) {
    const to = this.sound;
    if (to && to.state !== "closed") {
      const { numberOfChannels, numberOfFrames, sampleRate } = sound;
      const buffer = to.createBuffer(numberOfChannels, numberOfFrames, sampleRate);
      for (let c = 0; c < numberOfChannels; c++) {
        sound.copyTo(buffer.getChannelData(c), { planeIndex: c, format: "f32-planar" });
      }
      const source = to.createBufferSource();
      source.buffer = buffer;
      source.connect(this.volume!);
      const now = to.currentTime;
      // Behind: start again a little ahead. Far ahead (the computer slept): leave this one out.
      if (this.soundAt < now) this.soundAt = now + 0.06;
      if (this.soundAt < now + 0.4) {
        source.start(this.soundAt);
        this.soundAt += buffer.duration;
      }
    }
    sound.close();
  }
}
