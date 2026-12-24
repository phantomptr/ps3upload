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
  /** Two bytes for each point, high one first: 5 bits red, 6 green, 5 blue. */
  points: DataView;
}

/** A picture of the menu, which the plugin read out of the PS3's video memory. */
export function readMenu(raw: ArrayBuffer): Menu | null {
  if (raw.byteLength < 5) return null;
  const view = new DataView(raw);
  if (view.getUint8(0) !== 4) return null;
  const [width, height] = [view.getUint16(1), view.getUint16(3)];
  if (raw.byteLength !== 5 + 2 * width * height) return null;
  return { width, height, points: new DataView(raw, 5) };
}

/** The same as red, green, blue and opacity, 8 bits each. */
export function toRgba({ width, height, points }: Menu): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(4 * width * height);
  for (let i = 0, o = 0; o < out.length; i += 2, o += 4) {
    const p = points.getUint16(i);
    out[o] = ((p >> 11) * 527 + 23) >> 6;
    out[o + 1] = (((p >> 5) & 63) * 259 + 33) >> 6;
    out[o + 2] = ((p & 31) * 527 + 23) >> 6;
    out[o + 3] = 255;
  }
  return out;
}

/** `avc1.PPCCLL` from the settings (SPS) in H.264 data with start codes. */
export function avcCodec(data: Uint8Array): string | null {
  for (let i = 0; i + 6 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3]! & 31) === 7) {
      const hex = [...data.subarray(i + 4, i + 7)].map((b) => b.toString(16).padStart(2, "0"));
      return `avc1.${hex.join("")}`;
    }
  }
  return null;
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
  private soundAt = 0;
  private stopped = false;

  static works(): boolean {
    return typeof VideoDecoder !== "undefined";
  }

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onFirst: () => void,
  ) {
    // Made while the click that started it still counts, or the browser keeps it silent.
    if (typeof AudioDecoder !== "undefined") this.sound = new AudioContext({ sampleRate: 48000 });
  }

  take(p: Packet) {
    if (this.stopped) return;
    if (p.kind === "sound") this.takeSound(p);
    else this.takePicture(p);
  }

  /** The menu's picture: no decoder, no sound. */
  show(menu: Menu) {
    if (this.stopped || menu.width === 0) return;
    const { canvas } = this;
    if (canvas.width !== menu.width || canvas.height !== menu.height) {
      canvas.width = menu.width;
      canvas.height = menu.height;
    }
    canvas.getContext("2d")?.putImageData(new ImageData(toRgba(menu), menu.width, menu.height), 0, 0);
    this.onFirst();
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
      const codec = kind === "whole" ? avcCodec(data) : null;
      if (!codec) return;
      const g = this.canvas.getContext("2d");
      const decoder = new VideoDecoder({
        output: (frame) => {
          if (this.canvas.width !== frame.displayWidth || this.canvas.height !== frame.displayHeight) {
            this.canvas.width = frame.displayWidth;
            this.canvas.height = frame.displayHeight;
          }
          g?.drawImage(frame, 0, 0);
          frame.close();
          this.onFirst();
        },
        // Damaged data: it goes on with the next whole picture.
        error: () => {
          if (this.video === decoder) this.video = null;
        },
      });
      decoder.configure({ codec, optimizeForLatency: true });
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
      source.connect(to.destination);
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
