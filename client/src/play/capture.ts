/** The PS3's picture from a capture device of this computer, while our plugin on the PS3 has the controller. */
import { useSyncExternalStore } from "react";

export interface CaptureDevice {
  id: string;
  name: string;
}
const KEY = "ps3upload.capture";
export const canCapture = () => typeof navigator.mediaDevices?.getUserMedia === "function" && !/Android|iPhone|iPad/.test(navigator.userAgent);
export const lastDevice = () => localStorage.getItem(KEY);

let stream: MediaStream | null = null;
const listeners = new Set<() => void>();
const set = (next: MediaStream | null) => {
  stream = next;
  listeners.forEach((l) => l());
};
const listen = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useCapture = () => useSyncExternalStore(listen, () => stream);

/** A device's name without what systems put around it, so that its picture and its sound are seen to belong together. */
export const plainName = (label: string) =>
  label
    .replace(/\([0-9a-f]{4}:[0-9a-f]{4}\)/gi, "")
    .replace(/\b(video|audio|digital|interface|capture|input|line|in|stereo|microphone)\b/gi, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();

/** The sound of the same device, never a microphone of the computer. */
export function soundOf(video: MediaDeviceInfo, all: readonly MediaDeviceInfo[]): MediaDeviceInfo | undefined {
  const audio = all.filter((d) => d.kind === "audioinput" && d.deviceId !== "default" && d.deviceId !== "communications");
  const name = plainName(video.label);
  return audio.find((d) => !!d.groupId && d.groupId === video.groupId) ?? (name ? audio.find((d) => plainName(d.label) === name) : undefined);
}

/** The names are there only after somebody allowed it. */
export async function captureDevices(): Promise<CaptureDevice[]> {
  const ask = await navigator.mediaDevices.getUserMedia({ video: true });
  ask.getTracks().forEach((track) => track.stop());
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "videoinput").map((d, n) => ({ id: d.deviceId, name: d.label || `${n + 1}` }));
}

export async function openCapture(id: string) {
  stopCapture();
  const all = await navigator.mediaDevices.enumerateDevices();
  const video = all.find((d) => d.kind === "videoinput" && d.deviceId === id);
  const sound = video && soundOf(video, all);
  const next = await navigator.mediaDevices.getUserMedia({
    video: { deviceId: { exact: id }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60 } },
    // As it is: what makes a voice clearer spoils a game.
    audio: sound ? { deviceId: { exact: sound.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
  });
  localStorage.setItem(KEY, id);
  next.getVideoTracks()[0]?.addEventListener("ended", stopCapture);
  set(next);
}

export function stopCapture() {
  stream?.getTracks().forEach((track) => track.stop());
  if (stream) set(null);
}
