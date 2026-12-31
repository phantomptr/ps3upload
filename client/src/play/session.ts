/** What plays now: one connection, one picture and one sound for the whole window, whichever screen is open. The Play screen
 *  shows it, and on every other screen a small window does. */
import { useSyncExternalStore } from "react";
import { stopCapture } from "./capture";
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
  /** Why it is `again`: a game was started from here, the PS3 stopped its Remote Play, or this computer lost the engine. */
  broke: "start" | "ps3" | "line";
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
/** What to try again after that. */
let wanted: Want = "menu";
export const lastWant = () => wanted;
let player: Player | null = null;
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let tried = 0;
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
  // On whatever screen that is. Not when `start` ended the one before.
  queueMicrotask(() => now || stopCapture());
}
export const forget = () => {
  ended = null;
  tell();
};

/** Leave Remote Play before asking the PS3 to launch a game on the TV. */
export async function leaveRemote(console: string) {
  if (now?.console.id !== console || now.want !== "remote") return;
  const s = socket;
  stop();
  if (!s || s.readyState === WebSocket.CLOSED) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    s.addEventListener("close", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** Plays with the PS3's own Remote Play, unless it does already. Answers when its picture is on: nothing, or why there is none. */
export function remote(console: Console): Promise<string | null> {
  if (now?.console.id !== console.id || now.want !== "remote") start(console, "remote");
  const mine = now?.console.id;
  return new Promise((answer) => {
    const look = () => {
      if (now?.console.id === mine && now?.state !== "on") return;
      listeners.delete(look);
      if (now?.console.id !== mine) answer(ended ?? t("play_ended"));
      else answer(now?.picture ? null : (now?.note ?? t("play_no_picture")));
    };
    listeners.add(look);
    look();
  });
}

/** `nowhere`: a place on the page for the picture until a screen takes it. */
let nowhere_: HTMLElement | undefined;
const nowhere = () => (nowhere_ ??= document.createElement("div"));

export function start(console: Console, want: Want) {
  stop();
  wanted = want;
  now = { console: { id: console.id, name: console.name }, want, state: "connecting", broke: "line", picture: false, size: null, inGame: false, note: null, silent: false };
  if (want !== "control") {
    const mine = new Player(
      nowhere(),
      (size) => player === mine && set({ size }),
      () => socket?.readyState === WebSocket.OPEN && socket.send("again"),
      (silent) => player === mine && now?.silent !== silent && set({ silent }),
      () => player === mine && stop(t(isSecureContext ? "play_no_picture" : "play_not_secure")),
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
  // Minecraft starts with one audio-only connection. LittleBigPlanet 3 repeatedly
  // sends ~460 audio packets and no video before dropping the connection.
  let sounds = 0;
  let sawVideo = false;
  let soundOnly = 0;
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
      if (packet) {
        if (packet.kind === "sound" || packet.kind === "atrac3") sounds++;
        else sawVideo = true;
        player?.take(packet);
      }
      return;
    }
    const m = JSON.parse(data) as { type: string; text?: string; picture?: boolean; why?: string };
    if (m.type === "ready") {
      tried = 0;
      set({ state: "on", picture: m.picture === true, note: m.why ?? null });
      told = "";
      send(last);
    } else if (m.type === "reset") {
      soundOnly = !sawVideo && sounds >= 200 ? soundOnly + 1 : 0;
      if (soundOnly >= 3) return stop(t("play_sound_only"));
      sounds = 0;
      sawVideo = false;
      player?.reset();
      if (now.state === "again") {
        set({ state: "on" });
        told = "";
        send(last);
      }
    } else if (m.type === "waiting") {
      // A game starts or ends on the PS3: its Remote Play is gone until that is ready.
      set({ state: "again", broke: Date.now() < startsUntil ? "start" : "ps3" });
    } else if (m.type === "closing") {
      // A game is being closed: the PS3 must have no session meanwhile. The engine lets the next one wait until that is over.
      socket = null;
      s.close();
      player?.reset();
      set({ state: "again", broke: "ps3", inGame: false });
      tried = 0;
      retry = setTimeout(connect, 1000);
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
    set({ state: "again", broke: "line" });
    retry = setTimeout(connect, wait);
  };
}

/** Until when a pause is that of a game somebody started from here. */
let startsUntil = 0;
export const gameStarts = () => void (startsUntil = Date.now() + 60_000);

/** What the PS3 was told last. */
let told = "";
/** What the controller is like now. */
export function send(state: Uint8Array) {
  last = state;
  // The buttons, and then the sticks, which are at 128 when nobody touches them.
  player?.pressed(state.some((v, i) => (i < 3 ? v > 0 : Math.abs(v - 128) > 24)));
  if (socket?.readyState !== WebSocket.OPEN || now?.state !== "on") return;
  if (state.join() === told) return;
  told = state.join();
  socket.send(new Uint8Array(state));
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

const BROKE = { start: "play_starting", ps3: "play_paused", line: "play_again" } as const;
export const stateText = (s: Session): Key =>
  s.state === "again" ? BROKE[s.broke] : s.want === "remote" ? "play_connecting_remote" : "play_connecting";
