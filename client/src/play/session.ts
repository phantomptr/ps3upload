/** What plays now: one connection, one picture and one sound for the whole window, whichever screen is open. The Play screen
 *  shows it, and on every other screen a small window does. */
import { useSyncExternalStore } from "react";
import { api, type Console } from "../api";
import type { Size } from "../picture";
import { Player, readMenu, readPacket } from "../stream";
import { type Key, t } from "../strings";

/** Nothing, the menu read out of its memory, or the PS3's own Remote Play. */
export type Want = "control" | "menu" | "remote";
export interface Session {
  console: { id: string; name: string };
  want: Want;
  /** `again`: the connection broke, and it is made anew. */
  state: "connecting" | "on" | "again";
  /** Whether a picture is coming, and the size of the last one; null before the first. */
  picture: boolean;
  size: Size | null;
  /** A game has the screen, which the menu's picture cannot show. */
  inGame: boolean;
  /** Why there is no picture. */
  note: string | null;
  /** The browser keeps the sound back until somebody touches the page. */
  silent: boolean;
}

const REST = new Uint8Array([0, 0, 0, 128, 128, 128, 128]);
/** After a break: how long to wait before each try, and when to give up. */
const TRIES = [400, 800, 1500, 3000, 5000, 5000, 8000];

let now: Session | null = null;
/** Why the last one ended. */
let ended: string | null = null;
let player: Player | null = null;
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let tried = 0;
/** Who holds the controls back: a dialog, a field somebody types in. */
const holders = new Set<string>();
let last: Uint8Array = REST;

const listeners = new Set<() => void>();
function set(change: Partial<Session>) {
  if (now) now = { ...now, ...change };
  tell();
}
let shown: { now: Session | null; ended: string | null } = { now: null, ended: null };
function tell() {
  shown = { now, ended };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useSession = () => useSyncExternalStore(subscribe, () => shown);
export const playing = () => now;
export const currentPlayer = () => player;

/** `why`: what the Play screen says after. */
export function stop(why: string | null = null) {
  clearTimeout(retry);
  const s = socket;
  socket = null;
  s?.close();
  player?.stop();
  player = null;
  now = null;
  ended = why;
  last = REST;
  tell();
}
export const forget = () => {
  ended = null;
  tell();
};

/** `nowhere`: a place on the page for the picture until a screen takes it. */
let nowhere_: HTMLElement | undefined;
const nowhere = () => (nowhere_ ??= document.createElement("div"));

export function start(console: Console, want: Want) {
  stop();
  if (want === "remote" && !Player.works()) {
    ended = t(isSecureContext ? "play_no_picture" : "play_not_secure");
    return tell();
  }
  now = { console: { id: console.id, name: console.name }, want, state: "connecting", picture: false, size: null, inGame: false, note: null, silent: false };
  if (want !== "control") {
    const mine = new Player(
      nowhere(),
      (size) => player === mine && set({ size }),
      () => socket?.readyState === WebSocket.OPEN && socket.send("again"),
      (silent) => player === mine && now?.silent !== silent && set({ silent }),
    );
    player = mine;
  }
  tried = 0;
  tell();
  connect();
}

function connect() {
  if (!now) return;
  const s = new WebSocket(api.playUrl(now.console.id, now.want));
  s.binaryType = "arraybuffer";
  socket = s;
  s.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
    if (socket !== s || !now) return;
    if (typeof data !== "string") {
      const picture = readMenu(data);
      if (picture) {
        const inGame = picture.width === 0;
        if (inGame !== now.inGame) set({ inGame });
        void player?.show(picture);
        return;
      }
      const packet = readPacket(data);
      if (packet) player?.take(packet);
      return;
    }
    const m = JSON.parse(data) as { type: string; text?: string; picture?: boolean; why?: string };
    if (m.type === "ready") {
      tried = 0;
      set({ state: "on", picture: m.picture === true, note: m.why ?? null });
      told = "";
      send(last);
    } else if (m.type === "reset") {
      player?.reset();
    } else if (m.type === "error") {
      stop(m.text ?? t("play_ended"));
    }
  };
  s.onclose = () => {
    if (socket !== s || !now) return;
    socket = null;
    // A Wi-Fi that was gone for a moment, or a computer that slept. One that never got through is not tried again.
    const wait = now.state === "connecting" ? undefined : TRIES[tried++];
    if (wait === undefined) return stop(t("play_ended"));
    player?.reset();
    set({ state: "again" });
    retry = setTimeout(connect, wait);
  };
}

const gate = (state: Uint8Array) => new Uint8Array(holders.size ? REST : state);
/** What the PS3 was told last. */
let told = "";
/** What the controller is like now. */
export function send(state: Uint8Array) {
  last = state;
  if (socket?.readyState !== WebSocket.OPEN || now?.state !== "on") return;
  const next = gate(state);
  if (next.join() === told) return;
  told = next.join();
  socket.send(next);
}
/** A short press of buttons, by their bits, beside what is held. */
export function press(first: number, second: number, ms = 80) {
  const back = last;
  send(Uint8Array.from(back, (v, i) => (i === 0 ? v | first : i === 1 ? v | second : v)));
  setTimeout(() => send(back), ms);
}
/** While somebody holds them, nothing is pressed on the PS3, whatever happens here. */
export function hold(who: string, on: boolean) {
  const before = holders.size > 0;
  if (on) holders.add(who);
  else holders.delete(who);
  if (before !== holders.size > 0) send(last);
}

/** Shows the picture in `host`, until the answer is called or another place takes it. */
let place: HTMLElement | null = null;
export function showIn(host: HTMLElement): () => void {
  place = host;
  player?.into(host);
  return () => {
    if (place !== host) return;
    place = null;
    player?.into(nowhere());
  };
}
/** So that a new session finds the place that waits for it. */
listeners.add(() => {
  if (place && player) player.into(place);
});

export const stateText = (s: Session): Key =>
  s.state === "again" ? "play_again" : s.want === "remote" ? "play_connecting_remote" : "play_connecting";
