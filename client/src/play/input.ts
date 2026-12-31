/** Everything that plays: the keyboard, controllers, the on-screen controller, the page's own buttons and the mouse,
 *  as the one state that the engine sends to the PS3. */
import { type Button, isButton, merge, noPad, type Pad, padState, REST, type Sticks } from "../pad";
import { Controllers, devices } from "./controllers";
import { Macros } from "./macros";
import { Mouse } from "./mouse";
import type { Device } from "./profiles";
import { type Controls, controls, type Keys, USUAL_KEYS } from "./settings";
import { Turbo } from "./turbo";

/** What is read of a key. */
export type KeyPress = Pick<KeyboardEvent, "type" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "preventDefault"> & { repeat?: boolean };

/** A press of PS that is shorter gets this long: it opens a menu on the PS3, and must not be missed. */
export const PS_LASTS_MS = 100;
/** Who has it paused now, by a name of their own. */
const paused = new Set<string>();

/** While any owner has it paused, nothing goes to the PS3 and every key is the page's. */
export function pauseInput(owner: string, on: boolean) {
  if (on) paused.add(owner);
  else paused.delete(owner);
  input.look();
}

/** Somebody types into the page, or a window or menu is open over it. */
export function pageIsBusy(): boolean {
  if (document.querySelector("dialog[open], [popover]:popover-open")) return true;
  const at = document.activeElement;
  if (!(at instanceof HTMLElement)) return false;
  // What cannot be reached with Tab belongs to the game's picture: its keys are the PS3's.
  return at.isContentEditable || at.matches("input:not([tabindex='-1']), textarea, select");
}

/** What the held keys press. Opposite ones cancel each other, as on the real thing. */
export function padFromKeys(codes: Iterable<string>, keys: Keys): Pad {
  const held = new Set<Button>();
  const pushes = new Set<string>();
  for (const code of codes) {
    const action = keys[code];
    if (isButton(action)) held.add(action);
    else if (action) pushes.add(action);
  }
  for (const [a, b] of [["up", "down"], ["left", "right"]] as const) {
    if (held.has(a) && held.has(b)) {
      held.delete(a);
      held.delete(b);
    }
  }
  const way = (axis: string) => Number(pushes.has(`${axis}+`)) - Number(pushes.has(`${axis}-`));
  return { held, sticks: ["lx", "ly", "rx", "ry"].map(way) as Sticks };
}

/** The next of the buttons over the picture, or the one before; the last one is where it begins: Stop. They are not
 *  reached with Tab otherwise, for that is a key that plays. */
function toButton(picture: HTMLElement, back: boolean) {
  const all = [...picture.querySelectorAll<HTMLElement>("button:enabled, input:enabled, select:enabled")].filter(
    (e) => !e.closest("[data-layout]") && e.getClientRects().length > 0,
  );
  const at = all.indexOf(document.activeElement as HTMLElement);
  const next = at < 0 ? all.length - 1 : (at + (back ? -1 : 1) + all.length) % all.length;
  all[next]?.focus();
  // They go away while nobody moves the mouse.
  picture.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
}

interface World {
  controls: () => Controls;
  devices: () => readonly Device[];
  busy: () => boolean;
  now: () => number;
}

export class Input {
  /** What fingers do on the on-screen controller: change it, then call `look`. */
  readonly touch = noPad();
  /** What phones press that are controllers, by their number. */
  readonly phones = new Map<number, Pad>();
  /** Reads the controllers alone, also for the settings. */
  readonly controllers = new Controllers();
  /** The browser did not let the mouse be caught. */
  mouseRefused = false;
  private readonly keys = new Set<string>();
  private readonly page = new Set<Button>();
  private readonly mouse = new Mouse();
  private readonly turbo = new Turbo();
  private readonly macros = new Macros();
  private psSince: number | null = null;
  private last: Uint8Array = REST;
  /** Where the picture and its buttons are. */
  private picture: HTMLElement | null = null;
  /** The keys are at the picture's buttons, until Esc or a click. */
  private atButtons = false;
  private send: ((state: Uint8Array<ArrayBuffer>) => void) | null = null;

  constructor(private readonly world: World) {}

  /** Nothing is held any more. */
  clear() {
    this.keys.clear();
    this.page.clear();
    this.mouse.stop();
    this.turbo.stop();
    this.macros.stop();
    this.psSince = null;
    Object.assign(this.touch, noPad());
  }

  /** The seven bytes for the PS3 now. */
  read(now = this.world.now()): Uint8Array<ArrayBuffer> {
    if (paused.size || this.world.busy()) {
      this.clear();
      return padState(noPad());
    }
    const c = this.world.controls();
    const step = this.macros.held(now);
    const all = merge([
      this.controllers.read(this.world.devices(), c, now),
      padFromKeys(this.keys, c.keys ?? USUAL_KEYS),
      this.touch,
      ...this.phones.values(),
      { ...noPad(), held: this.page },
      { ...noPad(), held: new Set(step ? [step] : []) },
      this.mouse.read(c.mouse, now),
    ]);
    if (all.held.has("ps")) this.psSince ??= now;
    else if (this.psSince !== null && now - this.psSince < PS_LASTS_MS) all.held.add("ps");
    else this.psSince = null;
    return padState({ held: new Set(this.turbo.apply(all.held, c.turbo, c.rate, now)), sticks: all.sticks });
  }

  /** Sends what changed. After every change of its own the page calls it; the rest is looked at in every frame. */
  look = () => {
    if (!this.send) return;
    const now = this.world.now();
    const state = this.read(now);
    if (state.every((v, i) => v === this.last[i])) return;
    if (state.subarray(0, 3).some((v, i) => v !== this.last[i])) this.turbo.sent(now);
    this.last = state;
    this.send(state);
  };

  /** True when the key is the PS3's. */
  key(e: KeyPress): boolean {
    const down = e.type === "keydown";
    // While Cmd is down a Mac does not tell of keys that are let go.
    if (e.code.startsWith("Meta")) this.keys.clear();
    // A key that is let go is let go, whatever else is held.
    if (!down) this.keys.delete(e.code);
    const busy = paused.size > 0 || this.world.busy();
    if (down && !busy && this.picture && (this.atButtons || (e.code === "Tab" && e.shiftKey)) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      this.keys.clear();
      if (e.code === "Tab") {
        this.atButtons = true;
        e.preventDefault();
        toButton(this.picture, e.shiftKey);
      } else if (e.code === "Escape") {
        e.preventDefault();
        this.leaveButtons();
      }
      this.look();
      return false;
    }
    const macro = this.world.controls().macros.find((m) => m.code === e.code);
    const mine = !busy && !this.atButtons && (!!macro || (this.world.controls().keys ?? USUAL_KEYS)[e.code] !== undefined) && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (mine) {
      e.preventDefault();
      if (macro) {
        if (down && !e.repeat) this.macros.start(macro, this.world.now());
      } else if (down) this.keys.add(e.code);
    }
    this.look();
    return mine;
  }

  private leaveButtons() {
    if (this.atButtons) (document.activeElement as HTMLElement | null)?.blur();
    this.atButtons = false;
  }

  /** Only dismiss a notice when nobody is pressing anything or using the page. */
  get idle() {
    return !!this.send && !this.atButtons && !paused.size && !this.world.busy() && this.last.every((b, i) => b === REST[i]);
  }

  /** A button of the page itself, held or let go. */
  hold(button: Button, on: boolean) {
    if (on) this.page.add(button);
    else this.page.delete(button);
    this.look();
  }

  /** Plays until the answer is called. `send` gets every new state; `picture` is where a click catches the mouse, if
   *  that is wanted. */
  play(send: (state: Uint8Array<ArrayBuffer>) => void, picture?: HTMLElement | null): () => void {
    this.clear();
    this.last = Uint8Array.of(255); // so that the first one is sent
    this.send = send;
    this.picture = picture ?? null;
    this.atButtons = false;
    const end = new AbortController();
    const { signal } = end;
    let frame = 0;
    // A short press can begin and end between two frames: keys and fingers have a look of their own.
    const everyFrame = () => {
      frame = requestAnimationFrame(everyFrame);
      this.look();
    };
    everyFrame();
    // A controller is asked, it does not tell: more often than there are pictures, or a press waits for the next one.
    const often = setInterval(() => this.world.devices().length > 0 && this.look(), 4);
    // A key let go in another window is never heard of, and frames stop in a hidden one.
    const away = () => {
      this.clear();
      this.last = padState(noPad());
      send(padState(noPad()));
    };
    const key = (e: KeyboardEvent) => void this.key(e);
    window.addEventListener("keydown", key, { signal });
    window.addEventListener("keyup", key, { signal });
    window.addEventListener("blur", away, { signal });
    window.addEventListener("pointerdown", () => this.leaveButtons(), { signal, capture: true });
    document.addEventListener("visibilitychange", () => document.hidden && away(), { signal });
    if (picture) this.catchMouse(picture, signal);
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(often);
      end.abort();
      this.send = null;
      this.picture = null;
      this.atButtons = false;
      this.clear();
      if (picture && document.pointerLockElement === picture) document.exitPointerLock();
    };
  }

  private catchMouse(picture: HTMLElement, signal: AbortSignal) {
    const caught = () => document.pointerLockElement === picture;
    picture.addEventListener(
      "click",
      (e) => {
        if (!this.world.controls().mouse.on || caught() || paused.size || /touch|pen/.test((e as PointerEvent).pointerType)) return;
        if ((e.target as Element).closest("button, input, a, select, label")) return;
        // Older browsers answer nothing, and tell of a refusal below.
        void Promise.resolve(picture.requestPointerLock?.()).catch(() => (this.mouseRefused = true));
      },
      { signal },
    );
    document.addEventListener("pointerlockerror", () => (this.mouseRefused = true), { signal });
    document.addEventListener(
      "pointerlockchange",
      () => {
        this.mouse.stop();
        if (caught()) this.mouseRefused = false;
        this.look();
      },
      { signal },
    );
    const moved = (e: MouseEvent) => {
      if (!caught()) return;
      // A window came up over the game: it needs the mouse.
      if (paused.size || this.world.busy()) return document.exitPointerLock();
      if (e.type === "mousemove") this.mouse.move(e.movementX, e.movementY);
      else this.mouse.press(e.button, e.type === "mousedown");
      e.preventDefault();
      this.look();
    };
    for (const type of ["mousemove", "mousedown", "mouseup"] as const) document.addEventListener(type, moved, { signal });
    // The picture's own controls come up when the mouse moves over it; not while it plays.
    const quiet = (e: Event) => caught() && e.stopPropagation();
    for (const type of ["pointermove", "pointerdown"]) picture.addEventListener(type, quiet, { signal, capture: true });
  }
}

export const input = new Input({ controls, devices, busy: pageIsBusy, now: () => performance.now() });
