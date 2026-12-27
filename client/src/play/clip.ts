/** Records what is seen and heard in Play: a picture of a fixed size, whatever the window does meanwhile, and the sound. */
const KINDS = [
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];
/** It is kept in memory until it is saved. */
export const LONGEST = 10 * 60_000;
const SIZE = { w: 1920, h: 1080 };

export const clipKind = (works: (kind: string) => boolean) => KINDS.find((kind) => works(kind)) ?? null;
export const canRecord = () =>
  typeof MediaRecorder !== "undefined" && "captureStream" in HTMLCanvasElement.prototype && clipKind((k) => MediaRecorder.isTypeSupported(k)) !== null;

/** `source` in the shape it has on the screen: the points of the PS3's pictures are not square. */
export function drawTo(g: CanvasRenderingContext2D, source: HTMLCanvasElement, shape: number) {
  const { width, height } = g.canvas;
  const w = Math.min(width, height * shape);
  const h = w / shape;
  if (w < width || h < height) {
    g.fillStyle = "#000";
    g.fillRect(0, 0, width, height);
  }
  g.imageSmoothingQuality = "high";
  g.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
}

export class Clip {
  private readonly canvas = document.createElement("canvas");
  private readonly g: CanvasRenderingContext2D;
  private readonly recorder: MediaRecorder;
  private readonly parts: Blob[] = [];
  readonly since = Date.now();
  readonly done: Promise<Blob>;

  constructor(sound: MediaStream | null) {
    [this.canvas.width, this.canvas.height] = [SIZE.w, SIZE.h];
    this.g = this.canvas.getContext("2d", { alpha: false })!;
    const picture = this.canvas.captureStream(60);
    const kind = clipKind((k) => MediaRecorder.isTypeSupported(k))!;
    const stream = new MediaStream([...picture.getVideoTracks(), ...(sound?.getAudioTracks() ?? [])]);
    this.recorder = new MediaRecorder(stream, { mimeType: kind, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
    this.recorder.ondataavailable = ({ data }) => data.size && this.parts.push(data);
    this.done = new Promise((resolve, reject) => {
      this.recorder.onstop = () => {
        picture.getTracks().forEach((track) => track.stop());
        const clip = new Blob(this.parts, { type: kind.split(";")[0]! });
        if (clip.size) resolve(clip);
        else reject(new Error(""));
      };
      this.recorder.onerror = () => reject(new Error(""));
    });
    this.recorder.start(1000);
  }

  /** Another picture is on the screen. */
  drawn(source: HTMLCanvasElement, shape: number) {
    drawTo(this.g, source, shape);
  }

  stop() {
    if (this.recorder.state !== "inactive") this.recorder.stop();
  }
}
