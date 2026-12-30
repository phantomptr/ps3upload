/** The PS3's sound: a small buffer on the browser's own sound thread (ring.worklet.js), so that a busy page does not crackle, and
 *  what came in a burst does not stay late for ever. */
import { PlainAac } from "./aac";
import worklet from "./ring.worklet.js?url";

export const BUFFERS = [40, 60, 120] as const;
const KEY = "ps3upload.sound";
export interface SoundWish {
  /** 0 to 1. */
  volume: number;
  muted: boolean;
  /** Milliseconds to keep in store: less is sooner, more is steadier. */
  buffer: (typeof BUFFERS)[number];
}
/** What was chosen last; anything odd is as at first. */
export function readSound(raw: string | null, old: string | null = null): SoundWish {
  let was: Partial<Record<keyof SoundWish, unknown>> = {};
  try {
    was = (JSON.parse(raw ?? "{}") as typeof was | null) ?? {};
  } catch {
    // Not ours.
  }
  const volume = typeof was.volume === "number" ? was.volume : Number.parseFloat(old ?? "1");
  return {
    volume: volume >= 0 && volume <= 1 ? volume : 1,
    muted: was.muted === true,
    buffer: BUFFERS.find((b) => b === was.buffer) ?? 60,
  };
}
export const savedSound = () => readSound(localStorage.getItem(KEY), localStorage.getItem("ps3upload.volume"));
export const saveSound = (wish: SoundWish) => localStorage.setItem(KEY, JSON.stringify(wish));

export class Sound {
  private readonly context: AudioContext;
  private readonly volume: GainNode;
  /** Before the volume: a clip has the sound also when it is muted here. */
  private readonly all: GainNode;
  private ring: AudioWorkletNode | null = null;
  private wish: SoundWish = savedSound();
  private at = 0;
  private readonly plain = new PlainAac((file) => this.context.decodeAudioData(file), (planes) => this.give(planes, this.context.sampleRate));
  /** What waits to be heard, in ms, and how often there was nothing. */
  stats = { ms: 0, under: 0 };

  /** `onBlocked`: the browser keeps it silent until somebody touches the page. */
  constructor(private readonly onBlocked: (blocked: boolean) => void) {
    // Made while the click that started it still counts, or the browser keeps it silent.
    this.context = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" });
    this.volume = this.context.createGain();
    this.all = this.context.createGain();
    this.all.connect(this.volume);
    this.volume.connect(this.context.destination);
    this.set(this.wish);
    this.context.onstatechange = () => this.look();
    void this.context.audioWorklet?.addModule(worklet).then(
      () => {
        if (this.context.state === "closed") return;
        const ring = new AudioWorkletNode(this.context, "rp-audio", { numberOfInputs: 0, outputChannelCount: [2] });
        ring.port.onmessage = ({ data }: MessageEvent<{ ms: number; under: number }>) => (this.stats = data);
        ring.connect(this.all);
        this.ring = ring;
        this.set(this.wish);
      },
      // Then each piece is started by the page.
      () => undefined,
    );
    setTimeout(() => this.look(), 700);
  }

  private look() {
    this.onBlocked(this.context.state !== "running" && this.context.state !== "closed");
  }

  /** From a press or a key: now the browser lets it. */
  wake() {
    if (this.context.state !== "running" && this.context.state !== "closed") void this.context.resume().catch(() => undefined);
  }

  set(wish: SoundWish) {
    this.wish = wish;
    // The ear hears the square of it as even steps.
    this.volume.gain.setTargetAtTime(wish.muted ? 0 : wish.volume ** 2, this.context.currentTime, 0.015);
    this.ring?.port.postMessage({ target: (wish.buffer / 1000) * this.context.sampleRate });
  }

  /** Sound that is not decoded yet, where the browser does not lend its decoder. */
  decode(data: Uint8Array) {
    if (this.context.state !== "closed") this.plain.take(data);
  }

  /** Decoded sound; it is closed after. */
  play(sound: AudioData) {
    const { numberOfChannels, numberOfFrames, sampleRate } = sound;
    const planes = Array.from({ length: Math.min(2, numberOfChannels) }, (_, c) => {
      const plane = new Float32Array(numberOfFrames);
      sound.copyTo(plane, { planeIndex: c, format: "f32-planar" });
      return plane;
    });
    sound.close();
    this.give(planes, sampleRate);
  }

  /** Sound that was decoded by us, at 48 kHz. */
  samples(planes: Float32Array<ArrayBuffer>[]) {
    this.give(planes, 48000);
  }

  private give(planes: Float32Array<ArrayBuffer>[], sampleRate: number) {
    if (this.context.state === "closed" || !planes[0]?.length) return;
    if (this.ring) return this.ring.port.postMessage({ planes }, planes.map((p) => p.buffer));
    const buffer = this.context.createBuffer(planes.length, planes[0].length, sampleRate);
    planes.forEach((plane, c) => buffer.copyToChannel(plane, c));
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.all);
    const now = this.context.currentTime;
    // Behind: start again a little ahead. Far ahead (the computer slept): leave this one out.
    if (this.at < now) this.at = now + this.wish.buffer / 1000;
    if (this.at < now + 0.4) {
      source.start(this.at);
      this.at += buffer.duration;
    }
  }

  /** For a clip. */
  tap(): { stream: MediaStream; end: () => void } {
    const to = this.context.createMediaStreamDestination();
    this.all.connect(to);
    return { stream: to.stream, end: () => this.all.disconnect(to) };
  }

  close() {
    this.context.onstatechange = null;
    if (this.context.state !== "closed") void this.context.close();
  }
}
