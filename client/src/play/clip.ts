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

/** What the recorders take their picture from: always the same size, whatever the window does meanwhile. */
class Film {
  private readonly canvas = document.createElement("canvas");
  private readonly g: CanvasRenderingContext2D;
  private readonly picture: MediaStream;
  readonly stream: MediaStream;

  constructor(sound: MediaStream | null) {
    [this.canvas.width, this.canvas.height] = [SIZE.w, SIZE.h];
    this.g = this.canvas.getContext("2d", { alpha: false })!;
    this.picture = this.canvas.captureStream(60);
    this.stream = new MediaStream([...this.picture.getVideoTracks(), ...(sound?.getAudioTracks() ?? [])]);
  }
  /** Another picture is on the screen. */
  drawn(source: HTMLCanvasElement, shape: number) {
    drawTo(this.g, source, shape);
  }
  end() {
    this.picture.getTracks().forEach((track) => track.stop());
  }
}

class Tape {
  private readonly recorder: MediaRecorder;
  private readonly parts: Blob[] = [];
  readonly since = Date.now();
  readonly done: Promise<Blob>;

  constructor(stream: MediaStream) {
    const kind = clipKind((k) => MediaRecorder.isTypeSupported(k))!;
    this.recorder = new MediaRecorder(stream, { mimeType: kind, videoBitsPerSecond: 8_000_000, audioBitsPerSecond: 160_000 });
    this.recorder.ondataavailable = ({ data }) => data.size && this.parts.push(data);
    this.done = new Promise((resolve, reject) => {
      this.recorder.onstop = () => {
        const clip = new Blob(this.parts, { type: kind.split(";")[0]! });
        if (clip.size) resolve(clip);
        else reject(new Error(""));
      };
      this.recorder.onerror = () => reject(new Error(""));
    });
    // One that nobody wants any more may fail as it likes.
    this.done.catch(() => undefined);
    this.recorder.start(1000);
  }
  stop() {
    if (this.recorder.state !== "inactive") this.recorder.stop();
  }
}

export class Clip {
  private readonly film: Film;
  private readonly tape: Tape;
  readonly done: Promise<Blob>;

  constructor(sound: MediaStream | null) {
    this.film = new Film(sound);
    this.tape = new Tape(this.film.stream);
    this.done = this.tape.done.finally(() => this.film.end());
  }
  get since() {
    return this.tape.since;
  }
  drawn(source: HTMLCanvasElement, shape: number) {
    this.film.drawn(source, shape);
  }
  stop() {
    this.tape.stop();
  }
}

/** So much of what was is there at least. */
export const REPLAY = 30_000;

/** Records all the time, for "what was that?". A film cannot be cut at its start without making it anew, so two are recorded
 *  that begin half a minute apart, and the older one has the last 30 to 60 seconds. */
export class Replay {
  private readonly film: Film;
  private tapes: Tape[] = [];
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(sound: MediaStream | null) {
    this.film = new Film(sound);
    this.begin();
    this.timer = setInterval(() => {
      this.begin();
      while (this.tapes.length > 2) this.tapes.shift()!.stop();
    }, REPLAY);
  }
  private begin() {
    this.tapes.push(new Tape(this.film.stream));
  }
  drawn(source: HTMLCanvasElement, shape: number) {
    this.film.drawn(source, shape);
  }
  /** What was, until now. It goes on. */
  save(): Promise<Blob> {
    const tape = this.tapes.shift()!;
    if (!this.tapes.length) this.begin();
    tape.stop();
    return tape.done;
  }
  end() {
    clearInterval(this.timer);
    this.tapes.forEach((tape) => tape.stop());
    this.film.end();
  }
}
