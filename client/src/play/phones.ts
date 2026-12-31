/** Phones that are controllers for what plays here. The connection belongs to the window, as the game does. */
import { useSyncExternalStore } from "react";
import { api, type Invitation } from "../api";
import { padFrom } from "../pad";
import { input } from "./input";

export interface Phone {
  id: number;
  name: string;
  allowed: boolean;
}
interface Now {
  invitation: Invitation | null;
  phones: readonly Phone[];
}
const NONE: Now = { invitation: null, phones: [] };
let now = NONE;
let socket: WebSocket | null = null;
const listeners = new Set<() => void>();
const set = (next: Now) => {
  now = next;
  for (const id of input.phones.keys()) if (!now.phones.some((p) => p.id === id && p.allowed)) input.phones.delete(id);
  input.look();
  listeners.forEach((l) => l());
};
const listen = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const usePhones = () => useSyncExternalStore(listen, () => now);

export async function openPhones(console: string) {
  const invitation = await api.invitePhone(console);
  closePhones();
  const s = new WebSocket(api.phonesUrl());
  s.binaryType = "arraybuffer";
  socket = s;
  s.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
    if (socket !== s) return;
    if (typeof data === "string") return set({ ...now, phones: (JSON.parse(data) as { phones: Phone[] }).phones });
    const [id, ...state] = new Uint8Array(data);
    if (state.length !== 7 || !now.phones.some((p) => p.id === id && p.allowed)) return;
    input.phones.set(id!, padFrom(Uint8Array.from(state)));
    input.look();
  };
  s.onclose = () => socket === s && closePhones();
  set({ invitation, phones: [] });
}

/** The engine closes the door when the connection ends. */
export function closePhones() {
  const s = socket;
  socket = null;
  s?.close();
  if (now !== NONE) set(NONE);
}

export const decide = (id: number, allow: boolean) => socket?.send(JSON.stringify({ id, allow }));
export const stillWaits = (id: number) => now.phones.some((p) => p.id === id && !p.allowed);
