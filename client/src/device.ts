/** Where this page runs. In the desktop app and on the engine's own computer the files are chosen by their place
 *  there; a phone or another computer's browser hands them over instead (engine: inbox.rs). */
import type { LocalEntry } from "./api";

/** What our Android app gives the page (scripts/release/android/PS3Upload.kt). */
interface AndroidApp {
  filesGranted(): boolean;
  askForFiles(): void;
  /** The phone's bars above and below the page: their colour, and whether it is a dark one. */
  bars(colour: string, dark: boolean): void;
  /** The PS3's picture has the whole screen: no bars, and the screen stays on. Missing in an older app. */
  play?(on: boolean): void;
  /** Keeps the app running in the background until the engine at this port has nothing to send. */
  work(port: number): void;
}

declare global {
  interface Window {
    PS3UploadApp?: AndroidApp;
  }
}

export const android = () => window.PS3UploadApp ?? null;

export function handsOver(host = location.hostname, agent = navigator.userAgent): boolean {
  return !["127.0.0.1", "localhost", "[::1]"].includes(host) || /Android/.test(agent) || apple(agent);
}

/** An iPhone or iPad. */
export const apple = (agent = navigator.userAgent) => /iPhone|iPad/.test(agent) || isIPad(agent);

/** An iPad says it is a Mac; a Mac has no touch screen. */
const isIPad = (agent: string) => /Macintosh/.test(agent) && navigator.maxTouchPoints > 1;

/** `fetch` cannot say how far it got. */
export function handOver(file: File, onProgress: (part: number) => void, until?: AbortSignal): Promise<LocalEntry> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    if (until?.aborted) return reject(new Error("cancelled"));
    until?.addEventListener("abort", () => (request.abort(), reject(new Error("cancelled"))), { once: true });
    request.open("POST", `/api/inbox?name=${encodeURIComponent(file.name)}`);
    request.responseType = "json";
    request.upload.onprogress = (e) => onProgress(e.total ? e.loaded / e.total : 0);
    request.onerror = () => reject(new Error(""));
    request.onload = () => {
      const answer = request.response as (LocalEntry & { error?: string }) | null;
      if (request.status === 200 && answer) resolve(answer);
      else reject(new Error(answer?.error ?? `${request.status}`));
    };
    request.send(file);
  });
}

/** Somebody who plays with a controller does not touch the screen, and it would go dark. Answers how to end it. */
export function keepScreenOn(): () => void {
  let lock: Promise<WakeLockSentinel | undefined> | undefined;
  const ask = () => {
    // The system takes it back whenever the page is hidden.
    if (!document.hidden) lock = navigator.wakeLock?.request("screen").catch(() => undefined);
  };
  ask();
  document.addEventListener("visibilitychange", ask);
  return () => {
    document.removeEventListener("visibilitychange", ask);
    void lock?.then((l) => l?.release());
  };
}
