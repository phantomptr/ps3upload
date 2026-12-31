/** How somebody wants to play on this device: one entry in the browser's storage, checked field by field when read. */
import { useSyncExternalStore } from "react";
import { type Button, BUTTONS, isButton } from "../pad";
import { MACRO, type Macro } from "./macros";
import type { Axis, Profile, Source } from "./profiles";

/** What a key does: a button, or pushing a stick ("lx-": the left one to the left, "ry+": the right one down). */
export type StickPush = `${"l" | "r"}${"x" | "y"}${"-" | "+"}`;
export type Action = Button | StickPush;
export const STICK_PUSHES: readonly StickPush[] = ["ly-", "ly+", "lx-", "lx+", "ry-", "ry+", "rx-", "rx+"];
const isAction = (v: unknown): v is Action => isButton(v) || STICK_PUSHES.includes(v as StickPush);

/** By place on the keyboard (`KeyboardEvent.code`), so it is the same on every layout. */
export type Keys = Readonly<Record<string, Action>>;
export const USUAL_KEYS: Keys = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Enter: "cross", KeyX: "cross", Escape: "circle", Backspace: "circle",
  KeyZ: "square", KeyC: "triangle", KeyQ: "l1", KeyE: "r1", Digit1: "l2", Digit3: "r2",
  KeyF: "l3", KeyG: "r3", Space: "start", Tab: "select", KeyP: "ps",
  KeyW: "ly-", KeyS: "ly+", KeyA: "lx-", KeyD: "lx+",
  KeyI: "ry-", KeyK: "ry+", KeyJ: "rx-", KeyL: "rx+",
};

export const keysFor = (keys: Keys, action: Action) => Object.keys(keys).filter((code) => keys[code] === action);

/** `code` does `action` now and nothing else, and no other key does it. */
export function bind(keys: Keys, action: Action, code: string): Keys {
  return { ...Object.fromEntries(Object.entries(keys).filter(([k, a]) => k !== code && a !== action)), [code]: action };
}

/** Left and right, of how far out a stick still counts as let go: 0 to 1. */
export type DeadZones = [left: number, right: number];
export const USUAL_DEAD = 0.1;
export const MOST_DEAD = 0.9;

/** What is known of one controller. */
export interface OwnPad {
  profile?: Profile;
  dead?: DeadZones;
}

/** The parts of the on-screen controller that can be moved. */
export const PARTS = ["l", "r", "dpad", "shapes", "lstick", "rstick", "select", "start", "ps"] as const;
export type Part = (typeof PARTS)[number];
export type Way = "upright" | "sideways";
/** How far each was moved, in parts of the room's width and height. */
export type Places = Partial<Record<Part, [x: number, y: number]>>;

export const SIZES = ["s", "m", "l"] as const;
export const SHOWS = ["auto", "always", "never"] as const;
/** Presses a second. Each press and each letting go lasts 48 ms on its way to the PS3 (engine: play.rs), so faster
 *  than ten would only pile up there. */
export const TURBO = { least: 2, usual: 8, most: 10 };
export const FAINTEST = 0.25;

export interface Controls {
  /** Null: the usual ones. */
  keys: Keys | null;
  /** By what the browser calls it. */
  pads: Readonly<Record<string, OwnPad>>;
  /** What a controller's button does instead; null is nothing. */
  buttons: Readonly<Partial<Record<Button, Button | null>>>;
  /** SELECT and START together are PS. */
  combo: boolean;
  turbo: readonly Button[];
  rate: number;
  screen: {
    show: (typeof SHOWS)[number];
    size: (typeof SIZES)[number];
    opacity: number;
    buzz: boolean;
    /** The left stick is where the thumb lands. */
    float: boolean;
    places: Record<Way, Places>;
  };
  mouse: { on: boolean; speed: number; invert: boolean; left: Button | null; right: Button | null };
  macros: readonly Macro[];
  /** What is other in one game, by its ID. */
  games: Readonly<Record<string, GameControls>>;
  /** Games whose own ones are kept, but not used now. */
  aside: readonly string[];
}
/** What can be chosen for one game alone. Controllers and the on-screen one are the same everywhere. */
const OWN = ["keys", "buttons", "combo", "turbo", "rate", "mouse", "macros"] as const;
export type GameControls = Pick<Controls, (typeof OWN)[number]>;
const ownOf = (c: Controls) => Object.fromEntries(OWN.map((k) => [k, c[k]])) as unknown as GameControls;

type Loose = Record<string, unknown>;
const object = (v: unknown): Loose => (v && typeof v === "object" && !Array.isArray(v) ? (v as Loose) : {});
const number = (v: unknown, usual: number, least: number, most: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(most, Math.max(least, v)) : usual;
const oneOf = <T,>(v: unknown, all: readonly T[], usual: T) => (all.includes(v as T) ? (v as T) : usual);
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 256;
/** Only what `read` understands. */
function entries<T>(v: unknown, read: (value: unknown, key: string) => T | undefined): Record<string, T> {
  return Object.fromEntries(
    Object.entries(object(v)).flatMap(([key, value]) => {
      const got = read(value, key);
      return got === undefined ? [] : [[key, got]];
    }),
  );
}

function readSource(v: unknown): Source | undefined {
  const { b, a, d, rest, h, at } = object(v);
  if (count(b)) return { b };
  if (count(h) && count(at) && at < 8) return { h, at };
  if (!count(a) || (d !== 1 && d !== -1)) return undefined;
  return typeof rest === "number" && Math.abs(rest) <= 1.01 && Math.abs(d - rest) > 0.1 ? { a, d, rest } : { a, d };
}

function readAxis(v: unknown): Axis | null {
  const { a, inv, hat } = object(v);
  if (!count(a)) return null;
  return { a, ...(inv === true && { inv }), ...((hat === "x" || hat === "y") && { hat }) };
}

/** One with nothing to press is none. */
function readProfile(v: unknown): Profile | undefined {
  const { buttons, sticks } = object(v);
  if (!Array.isArray(buttons) || !Array.isArray(sticks)) return undefined;
  const good = buttons.flatMap((e): Profile["buttons"] => {
    const from = Array.isArray(e) && isButton(e[0]) ? readSource(e[1]) : undefined;
    return from ? [[e[0], from]] : [];
  });
  return good.length ? { buttons: good, sticks: [0, 1, 2, 3].map((i) => readAxis(sticks[i])) as Profile["sticks"] } : undefined;
}

function readPad(v: unknown): OwnPad | undefined {
  const { profile, dead } = object(v);
  const own: OwnPad = {};
  const good = readProfile(profile);
  if (good) own.profile = good;
  if (Array.isArray(dead)) own.dead = [number(dead[0], USUAL_DEAD, 0, MOST_DEAD), number(dead[1], USUAL_DEAD, 0, MOST_DEAD)];
  return own.profile || own.dead ? own : undefined;
}

const readPlaces = (v: unknown): Places =>
  entries(v, (place, part) =>
    PARTS.includes(part as Part) && Array.isArray(place)
      ? ([number(place[0], 0, -1, 1), number(place[1], 0, -1, 1)] as [number, number])
      : undefined,
  );

function readMacros(v: unknown): Macro[] {
  const found = new Map<string, Macro>();
  for (const one of Array.isArray(v) ? v : []) {
    const { code, steps, ms } = object(one);
    if (typeof code !== "string" || !code || found.has(code) || found.size >= MACRO.all || !Array.isArray(steps)) continue;
    const good = steps.filter(isButton).slice(0, MACRO.steps);
    if (good.length) found.set(code, { code, steps: good, ms: Math.round(number(ms, MACRO.usual, MACRO.least, MACRO.most)) });
  }
  return [...found.values()];
}

export function readControls(v: unknown): Controls {
  const all = object(v);
  const [screen, mouse] = [object(all.screen), object(all.mouse)];
  const places = object(screen.places);
  const keys = entries(all.keys, (action) => (isAction(action) ? action : undefined));
  const what = (b: unknown, usual: Button) => (b === null || isButton(b) ? b : usual);
  return {
    keys: Object.keys(keys).length ? keys : null,
    pads: entries(all.pads, readPad),
    buttons: entries(all.buttons, (to, from) => (isButton(from) && (to === null || isButton(to)) && to !== from ? to : undefined)),
    combo: all.combo === true,
    turbo: Array.isArray(all.turbo) ? BUTTONS.filter((b) => b !== "ps" && (all.turbo as unknown[]).includes(b)) : [],
    rate: Math.round(number(all.rate, TURBO.usual, TURBO.least, TURBO.most)),
    screen: {
      show: oneOf(screen.show, SHOWS, "auto"),
      size: oneOf(screen.size, SIZES, "m"),
      opacity: number(screen.opacity, 1, FAINTEST, 1),
      buzz: screen.buzz !== false,
      float: screen.float === true,
      places: { upright: readPlaces(places.upright), sideways: readPlaces(places.sideways) },
    },
    mouse: {
      on: mouse.on === true,
      speed: number(mouse.speed, 1, 0.2, 4),
      invert: mouse.invert === true,
      left: what(mouse.left, "r1"),
      right: what(mouse.right, "l1"),
    },
    macros: readMacros(all.macros),
    // Without games of their own: one step down is enough.
    games: entries(all.games, (own, id) => (/^[A-Z0-9]{4,12}$/.test(id) ? ownOf(readControls({ ...object(own), games: null })) : undefined)),
    aside: Array.isArray(all.aside) ? all.aside.filter((id): id is string => typeof id === "string" && id in object(all.games)) : [],
  };
}

const KEY = "ps3upload.controls";
let now: Controls | null = null;
const listeners = new Set<() => void>();

function load(): Controls {
  try {
    return readControls(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    // Broken, or a browser that keeps nothing.
    return readControls(null);
  }
}

const all = (): Controls => (now ??= load());
/** What runs on the PS3 that is played. */
let game: { id: string; title: string } | null = null;
let shown: Controls | null = null;

/** What holds now: in a game with controls of its own, those. */
export function controls(): Controls {
  if (shown) return shown;
  const base = all();
  const own = game && usesOwn(base, game.id) && base.games[game.id];
  return (shown = own ? { ...base, ...own } : base);
}
export const currentGame = () => game;

export function setGame(next: { id: string; title: string } | null) {
  if (next?.id === game?.id && next?.title === game?.title) return;
  game = next && /^[A-Z0-9]{4,12}$/.test(next.id) ? next : null;
  shown = null;
  for (const tell of listeners) tell();
}
/** Whether this game uses controls of its own. */
export const usesOwn = (c: Controls, id: string) => id in c.games && !c.aside.includes(id);
/** Turns them on or off. Turned off they are kept for the next time. They begin as those of all games. */
export function ownControls(on: boolean) {
  if (!game) return;
  const base = all();
  const { id } = game;
  const others = base.aside.filter((x) => x !== id);
  if (!on) store({ ...base, aside: id in base.games ? [...others, id] : others });
  else store({ ...base, aside: others, games: { ...base.games, [id]: base.games[id] ?? ownOf(base) } });
}

export function setControls(change: Partial<Controls>) {
  const base = all();
  const own = game && usesOwn(base, game.id) && base.games[game.id];
  if (!own) return store({ ...base, ...change });
  const mine = Object.fromEntries(Object.entries(change).filter(([k]) => (OWN as readonly string[]).includes(k)));
  const rest = Object.fromEntries(Object.entries(change).filter(([k]) => !(OWN as readonly string[]).includes(k)));
  store({ ...base, ...rest, games: { ...base.games, [game!.id]: { ...own, ...mine } } });
}

function store(next: Controls) {
  now = next;
  shown = null;
  try {
    localStorage.setItem(KEY, JSON.stringify(now));
  } catch {
    // It lasts until the page is closed.
  }
  for (const tell of listeners) tell();
}

export function setPad(id: string, change: OwnPad) {
  const { [id]: before, ...others } = controls().pads;
  const own = readPad({ ...before, ...change });
  setControls({ pads: own ? { ...others, [id]: own } : others });
}

function listen(tell: () => void) {
  // Another window of the app.
  const elsewhere = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    now = null;
    shown = null;
    tell();
  };
  listeners.add(tell);
  window.addEventListener("storage", elsewhere);
  return () => {
    listeners.delete(tell);
    window.removeEventListener("storage", elsewhere);
  };
}

export const useControls = (): Controls => useSyncExternalStore(listen, controls);
export const useCurrentGame = () => useSyncExternalStore(listen, currentGame);
