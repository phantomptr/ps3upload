import { Menu } from "lucide-react";
import { type CSSProperties, type PointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type Button, isDoubleTap, isPressed, stickAt, type Touch } from "./pad";
import { t } from "./strings";

interface Pad {
  /** What the PS3 is told now, from the keys, a controller and this one together. */
  state: Uint8Array;
  touch: Touch;
  /** After a change of `touch`. */
  tell: () => void;
  off?: boolean;
}

/** Buttons and sticks under several fingers at once. */
function useFingers({ touch, tell, off }: Pad) {
  const taps = useRef({ l: [0, -1], r: [0, -1] });
  const hold = (e: PointerEvent<Element>) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      // A finger that slides off stays on its button.
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // The pointer is gone already: its own `up` still comes.
    }
    navigator.vibrate?.(8);
  };
  const calm = {
    onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
    onDoubleClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  };

  const key = (button: Button) => {
    const release = () => {
      if (touch.held.delete(button)) tell();
    };
    return {
      ...calm,
      onPointerDown: (e: PointerEvent<Element>) => {
        if (off) return;
        hold(e);
        touch.held.add(button);
        tell();
      },
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    };
  };

  const stick = (which: "l" | "r") => {
    const at = which === "l" ? 0 : 2;
    const click = which === "l" ? "l3" : "r3";
    const move = (e: PointerEvent<Element>) => {
      const box = e.currentTarget.getBoundingClientRect();
      const [dx, dy] = [e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2];
      [touch.sticks[at], touch.sticks[at + 1]] = stickAt(dx, dy, box.width * 0.4);
      tell();
    };
    const release = (e: PointerEvent<Element>) => {
      if (!e.currentTarget.hasAttribute("data-held")) return;
      e.currentTarget.removeAttribute("data-held");
      // The end of a double tap does not begin another.
      if (touch.held.delete(click)) taps.current[which] = [0, -1];
      else taps.current[which][1] = e.timeStamp;
      [touch.sticks[at], touch.sticks[at + 1]] = [0, 0];
      tell();
    };
    return {
      ...calm,
      onPointerDown: (e: PointerEvent<Element>) => {
        if (off) return;
        hold(e);
        const [down, up] = taps.current[which] as [number, number];
        if (isDoubleTap(down, up, e.timeStamp)) touch.held.add(click);
        taps.current[which] = [e.timeStamp, -1];
        e.currentTarget.setAttribute("data-held", "");
        move(e);
      },
      onPointerMove: (e: PointerEvent<Element>) => {
        if (e.currentTarget.hasAttribute("data-held")) move(e);
      },
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    };
  };
  return { key, stick };
}

/** -1 to 1, from the byte the PS3 gets. */
const lean = (byte: number) => (byte - 128) / 128;

const SHAPES: [Button, string, number, number, ReactNode][] = [
  ["triangle", "Triangle", 0, -1, <path key="t" d="M0 -11.5 L11.5 8.5 L-11.5 8.5 Z" />],
  ["square", "Square", -1, 0, <rect key="s" x="-9.5" y="-9.5" width="19" height="19" rx="1" />],
  ["circle", "Circle", 1, 0, <circle key="c" r="10.5" />],
  ["cross", "Cross", 0, 1, <path key="x" d="M-9.5 -9.5 L9.5 9.5 M9.5 -9.5 L-9.5 9.5" />],
];
const COLOR: Partial<Record<Button, string>> = {
  triangle: "#4fc3a1",
  square: "#dd86bd",
  circle: "#f0736b",
  cross: "#7aa7f5",
};
const ARROWS: [Button, string, number][] = [
  ["up", "Up", 0],
  ["right", "Right", 90],
  ["down", "Down", 180],
  ["left", "Left", 270],
];
/** A key of the D-pad, with its point to the middle; drawn for Up. */
const PETAL = "M-16 -58 Q-16 -64 -10 -64 L10 -64 Q16 -64 16 -58 L16 -33 Q16 -29 13 -26 L3.5 -16.5 Q0 -13 -3.5 -16.5 L-13 -26 Q-16 -29 -16 -33 Z";

/** The PS3's controller on the page. It shows what is pressed, wherever it is pressed, and can be used itself. */
export function DrawnController(pad: Pad) {
  const { state, off } = pad;
  const { key, stick } = useFingers(pad);
  const on = (b: Button) => isPressed(state, b);
  const Key = (button: Button, name: string, children: ReactNode, at?: string) => (
    <g key={button} role="button" aria-label={name} aria-pressed={on(button)} data-on={on(button) || undefined} transform={at} className="pad-key" {...key(button)}>
      <title>{name}</title>
      {children}
    </g>
  );
  const shoulder = (button: Button, name: string, x: number, y: number, top: boolean) =>
    Key(
      button,
      name,
      <>
        <path
          className="pad-face"
          d={top ? "M-58 22 L-52 -6 Q-48 -20 -30 -21 L30 -21 Q48 -20 52 -6 L58 22 Z" : "M-62 18 L-60 -8 Q-59 -15 -50 -15 L50 -15 Q59 -15 60 -8 L62 18 Z"}
        />
        <text y={top ? 5 : 4} className="pad-word">
          {name}
        </text>
      </>,
      `translate(${x} ${y})`,
    );
  const thumb = (which: "l" | "r", x: number) => {
    const at = which === "l" ? 3 : 5;
    const [dx, dy] = [lean(state[at]!) * 17, lean(state[at + 1]!) * 17];
    const pressed = on(which === "l" ? "l3" : "r3");
    const name = t(which === "l" ? "pad_left_stick" : "pad_right_stick");
    return (
      <g role="group" aria-label={name} transform={`translate(${x} 322)`} className="pad-stick" data-on={pressed || undefined} {...stick(which)}>
        <title>{t("pad_stick_hint", { name, button: which === "l" ? "L3" : "R3" })}</title>
        <circle r="62" fill="url(#pad-body)" stroke="#fff" strokeOpacity="0.1" />
        <circle r="50" fill="#07080a" stroke="#000" strokeWidth="2" />
        <g transform={`translate(${dx} ${dy}) scale(${pressed ? 0.94 : 1})`}>
          <circle r="39" fill="url(#pad-stick)" stroke="#000" strokeWidth="1.5" />
          <circle r="29" className="pad-cap" />
          <path d="M-19 -13 A23 23 0 0 1 19 -13" fill="none" stroke="#fff" strokeOpacity="0.16" strokeWidth="2.5" strokeLinecap="round" />
        </g>
      </g>
    );
  };
  return (
    <svg viewBox="0 0 760 480" role="group" aria-label={t("play_buttons")} className="drawn-pad" data-off={off || undefined} direction="ltr">
      <defs>
        <linearGradient id="pad-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3b3e46" />
          <stop offset="0.45" stopColor="#23252a" />
          <stop offset="1" stopColor="#121317" />
        </linearGradient>
        <radialGradient id="pad-stick" cx="0.5" cy="0.3" r="0.75">
          <stop offset="0" stopColor="#4b4e57" />
          <stop offset="1" stopColor="#17181c" />
        </radialGradient>
        <linearGradient id="pad-key" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a4d56" />
          <stop offset="1" stopColor="#1d1f24" />
        </linearGradient>
      </defs>
      {shoulder("l2", "L2", 172, 30, true)}
      {shoulder("r2", "R2", 588, 30, true)}
      {shoulder("l1", "L1", 172, 72, false)}
      {shoulder("r1", "R1", 588, 72, false)}
      <path
        d="M196 86 C236 80 268 86 296 100 L464 100 C492 86 524 80 564 86 C630 94 668 146 690 226 C712 306 726 378 712 424 C700 462 654 468 626 434 C600 402 584 368 556 348 L204 348 C176 368 160 402 134 434 C106 468 60 462 48 424 C34 378 48 306 70 226 C92 146 130 94 196 86 Z"
        fill="url(#pad-body)"
        stroke="#000"
        strokeOpacity="0.5"
        strokeWidth="1.5"
      />
      <path
        d="M196 88 C236 82 268 88 296 102 L464 102 C492 88 524 82 564 88 C628 96 666 146 688 226"
        fill="none"
        stroke="#fff"
        strokeOpacity="0.22"
        strokeWidth="1.5"
      />
      <circle cx="172" cy="196" r="84" fill="#000" fillOpacity="0.22" />
      <circle cx="588" cy="196" r="84" fill="#000" fillOpacity="0.22" />

      {/* Which player it is: the first, once it is connected. */}
      {[0, 1, 2, 3].map((n) => (
        <rect key={n} x={341 + n * 21} y="122" width="14" height="5" rx="2.5" fill={n === 0 && !off ? "#ff5a52" : "#0b0c0e"} style={n === 0 && !off ? { filter: "drop-shadow(0 0 4px #ff5a52)" } : undefined} />
      ))}

      <g transform="translate(172 196)">
        {ARROWS.map(([button, name, turn]) =>
          Key(
            button,
            name,
            <>
              <path d={PETAL} className="pad-face" />
              <path d="M-6 -42 L0 -49 L6 -42 Z" fill="#fff" fillOpacity="0.75" />
            </>,
            `rotate(${turn})`,
          ),
        )}
      </g>
      <g transform="translate(588 196)">
        {SHAPES.map(([button, name, x, y, shape]) =>
          Key(
            button,
            name,
            <>
              <circle r="26" className="pad-face" />
              <g fill="none" stroke={COLOR[button]} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" className="pad-shape">
                {shape}
              </g>
            </>,
            `translate(${x * 47} ${y * 47})`,
          ),
        )}
      </g>

      {Key("select", "SELECT", <><rect x="-25" y="-26" width="50" height="44" fill="transparent" /><rect x="-20" y="-7" width="40" height="15" rx="4" className="pad-face" /><text y="-14" className="pad-small">SELECT</text></>, "translate(318 192)")}
      {Key("start", "START", <><rect x="-25" y="-26" width="50" height="44" fill="transparent" /><path d="M-18 -8 L20 0 L-18 8 Z" className="pad-face" strokeLinejoin="round" /><text y="-14" className="pad-small">START</text></>, "translate(442 192)")}
      {Key("ps", "PS", <><circle r="23" className="pad-face" /><text y="5" className="pad-word">PS</text></>, "translate(380 232)")}
      {thumb("l", 268)}
      {thumb("r", 492)}
    </svg>
  );
}

/** The space each layout is drawn for: a phone held sideways, and what is left under the picture upright. */
const DRAWN_FOR = { over: [844, 390], under: [390, 480] } as const;

export function fit(width: number, height: number, layout: "over" | "under"): number {
  if (!(width > 0) || !(height > 0)) return 1;
  const [w, h] = DRAWN_FOR[layout];
  return Math.round(Math.min(1.4, Math.max(0.7, Math.min(width / w, height / h))) * 1000) / 1000;
}

const LINE = "border-[1.5px] shadow-[0_0_3px_rgb(0_0_0/0.35)] transition-colors duration-75";
const line = (on: boolean) => `${LINE} ${on ? "border-white bg-white/50" : "border-white/70 bg-white/10"}`;
const GLYPH = "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.6)]";
const paint = (on: boolean) => ({ stroke: on ? "#fff" : "rgb(255 255 255 / 0.75)", fill: `rgb(255 255 255 / ${on ? 0.5 : 0.1})` });
const HIT = "pointer-events-auto flex touch-none select-none items-center justify-center";
/** A finger needs 44 px, however small the rest is drawn. */
const FINGER: CSSProperties = { minHeight: "calc(44px / var(--k))", minWidth: "calc(44px / var(--k))" };

/** The controller of a touch screen, as in PS4Upload and PS5Upload: thin lines `over` a picture that fills the
 *  screen, or `under` the picture of a phone held upright. */
export function TouchController({ layout, top = "0px", onMenu, ...pad }: Pad & { layout: "over" | "under"; top?: string; onMenu: () => void }) {
  const { state } = pad;
  const { key, stick } = useFingers(pad);
  const root = useRef<HTMLDivElement>(null);
  const [k, setK] = useState(1);
  useEffect(() => {
    const box = new ResizeObserver(([e]) => setK(fit(e!.contentRect.width, e!.contentRect.height, layout)));
    if (root.current) box.observe(root.current);
    return () => box.disconnect();
  }, [layout]);

  const on = (b: Button) => isPressed(state, b);
  const btn = (button: Button, name: string, size: string, art: ReactNode) => (
    <button key={button} type="button" tabIndex={-1} aria-label={name} className={`${HIT} ${size}`} style={FINGER} {...key(button)}>
      {art}
    </button>
  );
  const shoulder = (button: Button, name: string, corner: string) =>
    btn(button, name, "h-[44px] w-[84px]", (
      <span className={`flex h-[32px] w-[76px] items-center justify-center text-[13px] font-semibold tracking-wide ${GLYPH} ${line(on(button))}`} style={{ borderRadius: corner }}>
        {name}
      </span>
    ));
  const pill = (button: Button, name: string) =>
    btn(button, name, "h-[44px] min-w-[64px]", (
      <span className={`flex h-[24px] items-center rounded-full px-[10px] text-[10px] font-semibold tracking-wider ${GLYPH} ${line(on(button))}`}>{name}</span>
    ));
  const petal = ([button, name, turn]: (typeof ARROWS)[number]) =>
    btn(button, name, "h-[52px] w-[52px]", (
      <svg viewBox="-26 -65 52 52" width="52" height="52" aria-hidden>
        <g transform={`rotate(${turn} 0 -39)`} strokeWidth="1.5" strokeLinejoin="round" {...paint(on(button))}>
          <path d={PETAL} />
          <path d="M-5.5 -42 L0 -48 L5.5 -42" fill="none" stroke="#fff" strokeLinecap="round" strokeWidth="1.8" />
        </g>
      </svg>
    ));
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
  const thumb = (which: "l" | "r") => {
    const at = which === "l" ? 3 : 5;
    const [dx, dy] = [lean(state[at]!), lean(state[at + 1]!)];
    const pressed = on(which === "l" ? "l3" : "r3");
    return (
      <div
        role="group"
        aria-label={t(which === "l" ? "pad_left_stick" : "pad_right_stick")}
        className={`pointer-events-auto relative size-[124px] touch-none rounded-full ${LINE} ${dx || dy || pressed ? "border-white/80 bg-white/[0.12]" : "border-white/45 bg-white/[0.05]"}`}
        {...stick(which)}
      >
        <span
          className={`pointer-events-none absolute top-1/2 left-1/2 size-[54px] rounded-full ${line(pressed || !!dx || !!dy)}`}
          style={{ transform: `translate(calc(-50% + ${dx * 34}px), calc(-50% + ${dy * 34}px))` }}
        />
        <span className={`pointer-events-none absolute bottom-[6px] left-1/2 -translate-x-1/2 text-[9px] font-semibold ${pressed ? "text-white" : "text-white/45"}`}>
          {which === "l" ? "L3" : "R3"}
        </span>
      </div>
    );
  };

  const under = layout === "under";
  const [L, R, B] = ["left", "right", "bottom"].map((side) => `max(12px, env(safe-area-inset-${side}))`) as [string, string, string];
  const T = under ? "8px" : "max(10px, env(safe-area-inset-top))";
  /** `base` and `n` px that grow with the controller, but never less than `least`. */
  const plus = (base: string, n: number, least = 0) => `calc(${base} + max(${n}px * var(--k), ${least}px))`;
  const put = (origin: string, where: CSSProperties): CSSProperties => ({
    position: "absolute",
    transform: "scale(var(--k))",
    transformOrigin: origin,
    ...where,
  });
  const cluster = (side: "left" | "right"): CSSProperties =>
    under
      ? put(`top ${side}`, { top: plus(T, 104, 90), [side]: side === "left" ? L : R })
      : put(`${side} center`, { top: "58%", translate: "0 -50%", [side]: side === "left" ? L : R });
  const thumbAt = (side: "left" | "right") =>
    put(`bottom ${side}`, { bottom: under ? plus(B, 52, 44) : B, [side]: plus(side === "left" ? L : R, under ? 36 : 168) });
  const arrow = (i: number) => petal(ARROWS[i]!);
  const shape = (i: number) => face(SHAPES[i]!);

  return (
    <div
      ref={root}
      dir="ltr" // a controller has one layout in every language
      data-layout={layout}
      className={`pointer-events-none absolute z-10 select-none [-webkit-touch-callout:none] ${under ? "inset-x-0 bottom-0" : "inset-0"}`}
      style={{ top: under ? top : undefined, ["--k" as string]: k }}
    >
      <div style={put("top left", { top: T, left: L })}>
        <div className="ml-[8px] flex flex-col" style={{ rotate: under ? undefined : "6deg", transformOrigin: "top left" }}>
          {shoulder("l2", "L2", "16px 9px 9px 9px")}
          {shoulder("l1", "L1", "9px")}
        </div>
      </div>
      <div style={put("top right", { top: T, right: R })}>
        <div className="mr-[8px] flex flex-col items-end" style={{ rotate: under ? undefined : "-6deg", transformOrigin: "top right" }}>
          {shoulder("r2", "R2", "9px 16px 9px 9px")}
          {shoulder("r1", "R1", "9px")}
        </div>
      </div>
      <div style={cluster("left")}>{round(arrow(0), arrow(3), arrow(1), arrow(2))}</div>
      <div style={cluster("right")}>{round(shape(0), shape(1), shape(2), shape(3))}</div>
      <div style={thumbAt("left")}>{thumb("l")}</div>
      <div style={thumbAt("right")}>{thumb("r")}</div>
      <div style={put("bottom left", { bottom: B, left: L })}>{pill("select", "SELECT")}</div>
      <div style={put("bottom right", { bottom: B, right: R })}>{pill("start", "START")}</div>
      <div style={put("bottom center", { bottom: B, left: "50%", translate: "-50% 0" })} className="flex">
        {btn("ps", "PS", "size-[44px]", <span className={`grid size-[36px] place-items-center rounded-full text-[11px] font-bold ${GLYPH} ${line(on("ps"))}`}>PS</span>)}
        <button type="button" tabIndex={-1} aria-label={t("play_menu_button")} onClick={onMenu} className={`${HIT} h-[44px] w-[52px]`} style={FINGER}>
          <span className={`grid h-[26px] w-[42px] place-items-center rounded-full ${GLYPH} ${line(false)}`}>
            <Menu size={15} aria-hidden />
          </span>
        </button>
      </div>
    </div>
  );
}

/** Whether fingers play: a touch screen, and no controller connected to it. */
export function useTouchScreen(controller: boolean): boolean {
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const coarse = matchMedia("(pointer: coarse)");
    const look = () => setTouch(coarse.matches);
    look();
    coarse.addEventListener("change", look);
    return () => coarse.removeEventListener("change", look);
  }, []);
  return touch && !controller;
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
