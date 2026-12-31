import { Menu } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Button, dpadAt, isDoubleTap, isPressed, type Pad as Held, stickAt } from "./pad";
import { type Box, keepInside, type Layout, roomFor } from "./play/room";
import { controls, type Part, PARTS, useControls } from "./play/settings";
import { t } from "./strings";

export interface Pad {
  /** What the PS3 is told now, from the keys, a controller and this one together. */
  state: Uint8Array;
  touch: Held;
  /** After a change of `touch`. */
  tell: () => void;
  off?: boolean;
}

/** Buttons and sticks under several fingers at once. */
function useFingers({ touch, tell, off }: Pad) {
  const taps = useRef({ l: [0, -1], r: [0, -1] });
  /** Which finger has which button or stick. A second one on the same changes nothing. */
  const on = useRef(new Map<string, number>());
  /** The middle of a stick on the screen, and how far is all the way. */
  const middle = useRef({ l: [0, 0, 1], r: [0, 0, 1] });
  // Turned to something else with a finger still on it: nothing may stay held.
  useEffect(() => {
    const fingers = on.current;
    return () => {
      if (!fingers.size) return;
      fingers.clear();
      touch.held.clear();
      touch.sticks = [0, 0, 0, 0];
      tell();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hold = (what: string, e: PointerEvent<Element>): boolean => {
    if (off) return false;
    e.preventDefault();
    e.stopPropagation();
    if (on.current.has(what)) return false;
    on.current.set(what, e.pointerId);
    try {
      // A finger that slides off stays on its button.
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is gone already: its own `up` still comes.
    }
    if (controls().screen.buzz) navigator.vibrate?.(8);
    return true;
  };
  const has = (what: string, e: PointerEvent<Element>) => on.current.get(what) === e.pointerId;
  const letGo = (what: string, e: PointerEvent<Element>) => has(what, e) && on.current.delete(what);
  const ends = (up: (e: PointerEvent<Element>) => void) => ({ onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up });
  const calm = {
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
    onDoubleClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  };

  /** Pressed without a finger or a mouse: by a screen reader. */
  const pressed = (button: Button) => (e: MouseEvent<Element>) => {
    if (off || e.detail !== 0) return;
    touch.held.add(button);
    tell();
    setTimeout(() => {
      touch.held.delete(button);
      tell();
    }, 100);
  };

  const key = (button: Button) => ({
    ...calm,
    onClick: pressed(button),
    onPointerDown: (e: PointerEvent<Element>) => {
      if (!hold(button, e)) return;
      touch.held.add(button);
      tell();
    },
    ...ends((e) => {
      if (!letGo(button, e)) return;
      touch.held.delete(button);
      tell();
    }),
  });

  /** All four keys at once: a thumb rolls from one to the next, and between two of them it presses both. */
  const dpad = () => {
    const press = (e: PointerEvent<Element>, now: boolean) => {
      const box = e.currentTarget.getBoundingClientRect();
      const keys = now ? dpadAt(e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2, box.width * 0.08) : [];
      for (const b of ["up", "down", "left", "right"] as const) {
        if (keys.includes(b)) touch.held.add(b);
        else touch.held.delete(b);
      }
      tell();
    };
    return {
      ...calm,
      onPointerDown: (e: PointerEvent<Element>) => hold("dpad", e) && press(e, true),
      onPointerMove: (e: PointerEvent<Element>) => has("dpad", e) && press(e, true),
      ...ends((e) => letGo("dpad", e) && press(e, false)),
    };
  };

  /** `lands`: a stick that is wherever the finger lands. It is told where, and answers how far is all the way. */
  const stick = (which: "l" | "r", lands?: (at: [number, number] | null) => number) => {
    const at = which === "l" ? 0 : 2;
    const click = which === "l" ? "l3" : "r3";
    const move = (e: PointerEvent<Element>) => {
      const [x, y, reach] = middle.current[which] as [number, number, number];
      [touch.sticks[at], touch.sticks[at + 1]] = stickAt(e.clientX - x, e.clientY - y, reach);
      tell();
    };
    return {
      ...calm,
      onPointerDown: (e: PointerEvent<Element>) => {
        if (!hold(which, e)) return;
        const [down, up] = taps.current[which] as [number, number];
        if (isDoubleTap(down, up, e.timeStamp)) touch.held.add(click);
        taps.current[which] = [e.timeStamp, -1];
        const box = e.currentTarget.getBoundingClientRect();
        middle.current[which] = lands
          ? [e.clientX, e.clientY, lands([e.clientX, e.clientY])]
          : [box.left + box.width / 2, box.top + box.height / 2, box.width * 0.4];
        move(e);
      },
      onPointerMove: (e: PointerEvent<Element>) => {
        if (has(which, e)) move(e);
      },
      ...ends((e) => {
        if (!letGo(which, e)) return;
        // The end of a double tap does not begin another.
        if (touch.held.delete(click)) taps.current[which] = [0, -1];
        else taps.current[which][1] = e.timeStamp;
        [touch.sticks[at], touch.sticks[at + 1]] = [0, 0];
        lands?.(null);
        tell();
      }),
    };
  };
  return { key, stick, dpad };
}

/** -1 to 1, from the byte the PS3 gets. */
const lean = (byte: number) => (byte - 128) / 128;

const SHAPES: [Button, string, number, number, ReactNode][] = [
  ["triangle", "Triangle", 0, -1, <path key="t" d="M0 -11.5 L11.5 8.5 L-11.5 8.5 Z" />],
  ["square", "Square", -1, 0, <rect key="s" x="-9.5" y="-9.5" width="19" height="19" rx="1" />],
  ["circle", "Circle", 1, 0, <circle key="c" r="10.5" />],
  ["cross", "Cross", 0, 1, <path key="x" d="M-9.5 -9.5 L9.5 9.5 M9.5 -9.5 L-9.5 9.5" />],
];
const ARROWS: [Button, string, number][] = [
  ["up", "Up", 0],
  ["right", "Right", 90],
  ["down", "Down", 180],
  ["left", "Left", 270],
];
/** A key of the D-pad, with its point to the middle; drawn for Up. */
const PETAL = "M-16 -58 Q-16 -64 -10 -64 L10 -64 Q16 -64 16 -58 L16 -33 Q16 -29 13 -26 L3.5 -16.5 Q0 -13 -3.5 -16.5 L-13 -26 Q-16 -29 -16 -33 Z";

const LINE = "border-[1.5px] shadow-[0_0_3px_rgb(0_0_0/0.35)] transition-colors duration-75";
const line = (on: boolean) => `${LINE} ${on ? "border-white bg-white/50" : "border-white/70 bg-white/10"}`;
const GLYPH = "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]";
const paint = (on: boolean) => ({ stroke: on ? "#fff" : "rgb(255 255 255 / 0.75)", fill: `rgb(255 255 255 / ${on ? 0.5 : 0.1})` });
const HIT = "pointer-events-auto flex touch-none select-none items-center justify-center";
/** A finger needs 44 px, however small the rest is drawn. */
const FINGER: CSSProperties = { minHeight: "calc(44px / var(--k))", minWidth: "calc(44px / var(--k))" };

/** What each part is called where it is moved. */
const partName = (part: Part) =>
  ({
    l: "L1, L2",
    r: "R1, R2",
    dpad: t("ctl_dpad"),
    shapes: "✕ ○ □ △",
    lstick: t("pad_left_stick"),
    rstick: t("pad_right_stick"),
    select: "SELECT",
    start: "START",
    ps: "PS",
  })[part];

/** The controller of a touch screen, as in PS4Upload and PS5Upload: thin lines `over` a picture that fills the
 *  screen, or `under` the picture of a phone held upright. With `onMove` nothing plays, and its parts can be moved. */
export function TouchController({
  layout,
  top = "0px",
  onMenu,
  onMove,
  ...pad
}: Pad & { layout: Layout; top?: string; onMenu: () => void; onMove?: (part: Part, to: [x: number, y: number]) => void }) {
  const { state } = pad;
  const { screen } = useControls();
  const { key, stick, dpad } = useFingers(pad);
  const root = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0, bottom: 12 });
  /** Where each part is when nobody moved it. */
  const [homes, setHomes] = useState<Partial<Record<Part, Box>>>({});
  /** The left stick is away from its place, under a thumb. */
  const [landed, setLanded] = useState<[number, number] | null>(null);
  const under = layout === "under";
  const { k, short } = roomFor(room.w, room.h, layout, screen.size, room.bottom);

  useLayoutEffect(() => {
    const el = root.current!;
    const look = () => setRoom({ w: el.offsetWidth, h: el.offsetHeight, bottom: Number.parseFloat(getComputedStyle(el).paddingBottom) || 12 });
    look();
    const box = new ResizeObserver(look);
    box.observe(el);
    return () => box.disconnect();
  }, [layout]);

  const moved = (part: Part): [number, number] => {
    const [x, y] = screen.places[under ? "upright" : "sideways"][part] ?? [0, 0];
    return x || y ? keepInside(homes[part], room.w, room.h, [x * room.w, y * room.h]) : [0, 0];
  };
  useLayoutEffect(() => {
    const el = root.current!;
    const all = el.getBoundingClientRect();
    const now: Partial<Record<Part, Box>> = {};
    for (const part of PARTS) {
      const at = el.querySelector(`[data-part="${part}"]`)?.getBoundingClientRect();
      const [x, y] = moved(part);
      if (at) now[part] = { x: at.left - all.left - x, y: at.top - all.top - y, w: at.width, h: at.height };
    }
    setHomes(now);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, k, short, layout]);

  const on = (b: Button) => isPressed(state, b);
  const btn = (button: Button, name: string, size: string, art: ReactNode) => (
    <button key={button} type="button" tabIndex={-1} aria-label={name} className={`${HIT} ${size}`} style={FINGER} {...key(button)}>
      {art}
    </button>
  );
  /** A finger finds it without a look: much larger than it is drawn, and up to the edge of the screen. */
  const shoulder = (button: Button, name: string, side: "left" | "right", corner: string) =>
    btn(button, name, `h-[50px] w-[108px] ${side === "left" ? "justify-start! pl-[12px]" : "justify-end! pr-[12px]"}`, (
      <span className={`flex h-[32px] w-[76px] items-center justify-center text-[13px] font-semibold tracking-wide ${GLYPH} ${line(on(button))}`} style={{ borderRadius: corner }}>
        {name}
      </span>
    ));
  const pill = (button: Button, name: string) =>
    btn(button, name, "h-[44px] min-w-[64px]", (
      <span className={`flex h-[24px] items-center rounded-full px-[10px] text-[10px] font-semibold tracking-wider ${GLYPH} ${line(on(button))}`}>{name}</span>
    ));
  // The four together are under the finger, see `dpad`.
  const petal = ([button, name, turn]: (typeof ARROWS)[number]) => (
    <button type="button" tabIndex={-1} aria-label={name} className="pointer-events-none grid size-[52px] place-items-center" onClick={key(button).onClick}>
      <svg viewBox="-26 -65 52 52" width="52" height="52" aria-hidden>
        <g transform={`rotate(${turn} 0 -39)`} strokeWidth="1.5" strokeLinejoin="round" {...paint(on(button))}>
          <path d={PETAL} />
          <path d="M-5.5 -42 L0 -48 L5.5 -42" fill="none" stroke="#fff" strokeLinecap="round" strokeWidth="1.8" />
        </g>
      </svg>
    </button>
  );
  const face = ([button, name, , , shape]: (typeof SHAPES)[number]) =>
    btn(button, name, "h-[52px] w-[52px]", (
      <svg viewBox="-26 -26 52 52" width="52" height="52" aria-hidden>
        <circle r="22.5" strokeWidth="1.5" {...paint(on(button))} />
        <g transform="scale(0.85)" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinejoin="round" strokeLinecap="round">
          {shape}
        </g>
      </svg>
    ));
  /** Four keys round an empty middle. */
  const round = (up: ReactNode, left: ReactNode, right: ReactNode, down: ReactNode) => (
    <div className="grid grid-cols-3 grid-rows-3">
      <span className="col-start-2">{up}</span>
      <span className="col-start-1 row-start-2">{left}</span>
      <span className="col-start-3 row-start-2">{right}</span>
      <span className="col-start-2 row-start-3">{down}</span>
    </div>
  );
  const thumb = (which: "l" | "r", rest?: ReturnType<typeof stick>) => {
    const at = which === "l" ? 3 : 5;
    const [dx, dy] = [lean(state[at]!), lean(state[at + 1]!)];
    const far = Math.max(1, Math.hypot(dx, dy));
    const pressed = on(which === "l" ? "l3" : "r3");
    return (
      <div
        ref={which === "l" ? ring : undefined}
        role="group"
        aria-label={t(which === "l" ? "pad_left_stick" : "pad_right_stick")}
        className={`${rest ? "pointer-events-auto" : ""} relative size-[124px] touch-none rounded-full ${LINE} ${dx || dy || pressed ? "border-white/80 bg-white/[0.12]" : "border-white/45 bg-white/[0.05]"}`}
        {...rest}
      >
        <span
          className={`pointer-events-none absolute top-1/2 left-1/2 size-[54px] rounded-full ${line(pressed || !!dx || !!dy)}`}
          style={{ transform: `translate(calc(-50% + ${(dx / far) * 34}px), calc(-50% + ${(dy / far) * 34}px))` }}
        />
        <span className={`pointer-events-none absolute bottom-[6px] left-1/2 -translate-x-1/2 text-[9px] font-semibold ${pressed ? "text-white" : "text-white/45"}`}>
          {which === "l" ? "L3" : "R3"}
        </span>
      </div>
    );
  };
  const floats = screen.float && !onMove;
  const lands = (at: [number, number] | null) => {
    const box = ring.current!.getBoundingClientRect();
    // It may still be where it landed before.
    const [x, y] = landed ?? [0, 0];
    setLanded(at && [at[0] - box.left - box.width / 2 + x, at[1] - box.top - box.height / 2 + y]);
    return box.width * 0.4;
  };

  const [L, R, B] = ["left", "right", "bottom"].map((side) => `max(12px, env(safe-area-inset-${side}))`) as [string, string, string];
  const T = under ? "8px" : "max(10px, env(safe-area-inset-top))";
  /** `base` and `n` px that grow with the controller, but never less than `least`. */
  const plus = (base: string, n: number, least = 0) => `calc(${base} + max(${n}px * var(--k), ${least}px))`;
  const put = (part: Part, origin: string, where: CSSProperties, children: ReactNode) => {
    const [x, y] = moved(part);
    const [fx, fy] = (part === "lstick" && landed) || [0, 0];
    const move = (dx: number, dy: number) => {
      const [toX, toY] = keepInside(homes[part], room.w, room.h, [dx, dy]);
      onMove?.(part, [toX / room.w, toY / room.h]);
    };
    const drag = onMove && {
      role: "button",
      tabIndex: 0,
      "aria-label": partName(part),
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.from = [e.clientX - x, e.clientY - y].join();
      },
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
        const [fromX, fromY] = (e.currentTarget.dataset.from ?? "").split(",").map(Number);
        if (fromY !== undefined) move(e.clientX - fromX!, e.clientY - fromY);
      },
      onLostPointerCapture: (e: PointerEvent<HTMLDivElement>) => {
        delete e.currentTarget.dataset.from;
      },
      onKeyDown: (e: KeyboardEvent) => {
        const by = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
        if (!by) return;
        e.preventDefault();
        move(x + by[0]!, y + by[1]!);
      },
    };
    return (
      <div
        data-part={part}
        {...drag}
        className={onMove && "pointer-events-auto cursor-move touch-none rounded-2xl outline-2 outline-dashed outline-white/60 focus-visible:outline-solid focus-visible:outline-white"}
        style={{
          position: "absolute",
          transform: `translate(${x + fx}px, ${y + fy}px) scale(var(--k))`,
          transformOrigin: origin,
          // What opens the menu is on the last one: it has to be found.
          opacity: onMove ? undefined : part === "ps" ? Math.max(0.7, screen.opacity) : screen.opacity,
          ...where,
        }}
      >
        {onMove ? (
          <div aria-hidden className="pointer-events-none [&_*]:pointer-events-none!">
            {children}
          </div>
        ) : (
          children
        )}
      </div>
    );
  };
  const cluster = (side: "left" | "right"): [string, CSSProperties] =>
    under
      ? [`top ${side}`, { top: plus(T, 104, 90), [side]: side === "left" ? L : R }]
      : [`${side} center`, { top: "58%", translate: "0 -50%", [side]: side === "left" ? L : R }];
  const thumbAt = (side: "left" | "right"): [string, CSSProperties] => {
    const edge = side === "left" ? L : R;
    return [
      `bottom ${side}`,
      short
        ? { bottom: B, [side]: `calc(${edge} + 8px + max(80px * var(--k), 44px))` }
        : { bottom: under ? plus(B, 52, 44) : B, [side]: plus(edge, under ? 36 : 168) },
    ];
  };
  const arrow = (i: number) => petal(ARROWS[i]!);
  const shape = (i: number) => face(SHAPES[i]!);
  const tilt = (side: "left" | "right"): CSSProperties => ({ rotate: under ? undefined : side === "left" ? "6deg" : "-6deg", transformOrigin: `top ${side}`, [side === "left" ? "marginLeft" : "marginRight"]: under ? 0 : 12 });

  return (
    <div
      ref={root}
      dir="ltr" // a controller has one layout in every language
      data-layout={layout}
      className={`pointer-events-none absolute z-10 select-none [-webkit-touch-callout:none] ${under ? "inset-x-0 bottom-0" : "inset-0"}`}
      // The space at the bottom is only there to be measured.
      style={{ top: under ? top : undefined, paddingBottom: B, ["--k" as string]: k }}
    >
      {floats && <div className="pointer-events-auto absolute inset-y-0 left-0 w-1/2 touch-none" {...stick("l", lands)} />}
      {put("l", "top left", { top: T, left: `calc(${L} - 12px)` }, (
        <div className="flex flex-col" style={tilt("left")}>
          {shoulder("l2", "L2", "left", "16px 9px 9px 9px")}
          {shoulder("l1", "L1", "left", "9px")}
        </div>
      ))}
      {put("r", "top right", { top: T, right: `calc(${R} - 12px)` }, (
        <div className="flex flex-col items-end" style={tilt("right")}>
          {shoulder("r2", "R2", "right", "9px 16px 9px 9px")}
          {shoulder("r1", "R1", "right", "9px")}
        </div>
      ))}
      {put("dpad", ...cluster("left"), <div className="pointer-events-auto touch-none" {...dpad()}>{round(arrow(0), arrow(3), arrow(1), arrow(2))}</div>)}
      {put("shapes", ...cluster("right"), round(shape(0), shape(1), shape(2), shape(3)))}
      {put("lstick", ...thumbAt("left"), thumb("l", floats ? undefined : stick("l")))}
      {put("rstick", ...thumbAt("right"), thumb("r", stick("r")))}
      {put("select", "bottom left", { bottom: B, left: L }, pill("select", "SELECT"))}
      {put("start", "bottom right", { bottom: B, right: R }, pill("start", "START"))}
      {put("ps", "bottom center", { bottom: short ? plus(B, 128, 92) : B, left: "50%", translate: "-50% 0" }, (
        <div className="flex">
          {btn("ps", "PS", "size-[44px]", <span className={`grid size-[36px] place-items-center rounded-full text-[11px] font-bold ${GLYPH} ${line(on("ps"))}`}>PS</span>)}
          <button type="button" tabIndex={-1} aria-label={t("play_menu_button")} onClick={onMenu} className={`${HIT} h-[44px] w-[52px]`} style={FINGER}>
            <span className={`grid h-[26px] w-[42px] place-items-center rounded-full ${GLYPH} ${line(false)}`}>
              <Menu size={15} aria-hidden />
            </span>
          </button>
        </div>
      ))}
    </div>
  );
}

/** Whether the on-screen controller plays. Unless its owner said so: on a touch screen, and while no controller is connected. */
export function useTouchScreen(controller: boolean): boolean {
  const { show } = useControls().screen;
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const coarse = matchMedia("(pointer: coarse)");
    const look = () => setTouch(coarse.matches);
    look();
    coarse.addEventListener("change", look);
    return () => coarse.removeEventListener("change", look);
  }, []);
  return show === "always" || (show === "auto" && touch && !controller);
}

/** Whether the window is higher than wide. */
export function useUpright(): boolean {
  const [upright, setUpright] = useState(() => innerHeight > innerWidth);
  useEffect(() => {
    const look = () => setUpright(innerHeight > innerWidth);
    window.addEventListener("resize", look);
    return () => window.removeEventListener("resize", look);
  }, []);
  return upright;
}
