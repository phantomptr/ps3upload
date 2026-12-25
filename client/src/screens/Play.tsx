import { Gamepad2, Keyboard, Maximize, MonitorPlay, Square } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console } from "../api";
import { type Button as PadButton, KEYS, padState } from "../pad";
import { Player, readMenu, readPacket } from "../stream";
import { t } from "../strings";
import { Button, Card, IconButton, Notice, Page, Spinner } from "../ui";

type State = "off" | "connecting" | "on";
/** Nothing, the menu read out of its memory, or the PS3's own Remote Play. */
export type Want = "control" | "menu" | "remote";

/** Shown under the picture, in this order. */
const KEY_NAMES: [string, string][] = [
  ["Arrows", "↑ ↓ ← →"],
  ["Enter / X", "✕"],
  ["Esc / Backspace", "○"],
  ["Z", "□"],
  ["S", "△"],
  ["Q / E", "L1 / R1"],
  ["1 / 3", "L2 / R2"],
  ["Space", "START"],
  ["Tab", "SELECT"],
  ["P", "PS"],
];

export function Play({ console }: { console: Console }) {
  const [state, setState] = useState<State>("off");
  const [picture, setPicture] = useState(false);
  const [shown, setShown] = useState(false);
  const [inGame, setInGame] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [padName, setPadName] = useState<string | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const player = useRef<Player | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const held = useRef(new Set<PadButton>());
  const tell = useRef(() => {});

  const stop = useCallback(() => {
    const s = socket.current;
    socket.current = null;
    s?.close();
    player.current?.stop();
    player.current = null;
    held.current.clear();
    setState("off");
    setPicture(false);
    setShown(false);
    setInGame(false);
  }, []);
  useEffect(() => stop, [stop]);

  const start = (want: Want) => {
    stop();
    setNote(null);
    if (want === "remote" && !Player.works()) {
      setNote(t("play_no_picture", { url: location.origin }));
      return;
    }
    setState("connecting");
    if (want !== "control" && canvas.current) {
      player.current = new Player(canvas.current, () => setShown(true));
    }
    const s = new WebSocket(api.playUrl(console.id, want));
    s.binaryType = "arraybuffer";
    socket.current = s;
    s.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (socket.current !== s) return;
      if (typeof data !== "string") {
        const picture = readMenu(data);
        if (picture) {
          setInGame(picture.width === 0);
          void player.current?.show(picture);
          return;
        }
        const packet = readPacket(data);
        if (packet) player.current?.take(packet);
        return;
      }
      const m = JSON.parse(data) as { type: string; text?: string; picture?: boolean; why?: string };
      if (m.type === "ready") {
        setState("on");
        setPicture(m.picture === true);
        if (m.why) setNote(m.why);
      } else if (m.type === "reset") {
        player.current?.reset();
      } else if (m.type === "error") {
        stop();
        setNote(m.text ?? t("play_ended"));
      }
    };
    s.onclose = () => {
      if (socket.current !== s) return;
      stop();
      setNote(t("play_ended"));
    };
  };

  // One look per frame at the controller, and one at every key and button: a short press can begin and end
  // between two frames. Sent only when something changed.
  useEffect(() => {
    if (state !== "on") return;
    let last = "";
    let frame = 0;
    const look = () => {
      const pads = navigator.getGamepads?.() ?? [];
      const pad = pads.find((p) => p?.connected && p.mapping === "standard") ?? null;
      setPadName(pad?.id ?? null);
      send(padState(held.current, pad));
    };
    const everyFrame = () => {
      frame = requestAnimationFrame(everyFrame);
      look();
    };
    const send = (now: Uint8Array<ArrayBuffer>) => {
      if (now.join() !== last && socket.current?.readyState === WebSocket.OPEN) {
        last = now.join();
        socket.current.send(now);
      }
    };
    tell.current = look;
    everyFrame();
    const key = (e: KeyboardEvent) => {
      const button = KEYS[e.code];
      if (!button || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      if (e.type === "keydown") held.current.add(button);
      else held.current.delete(button);
      look();
    };
    // A key let go in another window is never heard of, and frames stop in a hidden one.
    const away = () => {
      held.current.clear();
      send(padState([], null));
    };
    const hidden = () => document.hidden && away();
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", away);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      cancelAnimationFrame(frame);
      tell.current = () => {};
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", away);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [state]);

  const pad = (button: PadButton, label: ReactNode, name: string) => (
    <PadKey key={button} button={button} name={name} held={held.current} tell={() => tell.current()} off={state !== "on"}>
      {label}
    </PadKey>
  );

  return (
    <Page icon={MonitorPlay} title={t("nav_play")} about={t("play_body")}>
      <div className="flex flex-col gap-4">

      <div className="flex flex-wrap items-center gap-2">
        {state === "off" ? (
          <>
            <Button look="primary" icon={<MonitorPlay size={16} />} onClick={() => start("menu")}>
              {t("play_menu")}
            </Button>
            <Button icon={<MonitorPlay size={16} />} onClick={() => start("remote")}>
              {t("play_picture")}
            </Button>
            <Button icon={<Gamepad2 size={16} />} onClick={() => start("control")}>
              {t("play_control")}
            </Button>
          </>
        ) : (
          <>
            {/* Not reached by the keys that play. */}
            <Button tabIndex={-1} icon={<Square size={16} />} onClick={stop}>
              {t("play_stop")}
            </Button>
            {picture && (
              <IconButton
                tabIndex={-1}
                label={t("play_full")}
                onClick={() => void screen.current?.requestFullscreen()}
              >
                <Maximize size={18} />
              </IconButton>
            )}
            <span role="status" className="flex items-center gap-2 text-(--muted)">
              {state === "connecting" && <Spinner />}
              {t(state === "connecting" ? "play_connecting" : "play_on")}
            </span>
          </>
        )}
      </div>
      {note && <Notice>{note}</Notice>}

      <div
        ref={screen}
        className={`relative max-w-5xl overflow-hidden rounded-(--radius-panel) bg-black ${picture ? "" : "hidden"}`}
      >
        <canvas ref={canvas} width={480} height={272} className="mx-auto block max-h-[62vh] max-w-full object-contain in-fullscreen:h-full in-fullscreen:max-h-none in-fullscreen:w-full" />
        {!shown && (
          <p className="absolute inset-0 grid place-items-center text-white">
            {t(inGame ? "play_in_game" : "play_waiting")}
          </p>
        )}
        {shown && inGame && (
          <p className="absolute inset-x-0 bottom-0 bg-black/70 p-3 text-center text-white">
            {t("play_in_game")}
          </p>
        )}
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className="card flex flex-col gap-4 p-5">
          <div className="flex justify-between">
            <div className="flex gap-2">
              {pad("l2", "L2", "L2")}
              {pad("l1", "L1", "L1")}
            </div>
            <div className="flex gap-2">
              {pad("r1", "R1", "R1")}
              {pad("r2", "R2", "R2")}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Cross
              up={pad("up", "↑", "Up")}
              left={pad("left", "←", "Left")}
              right={pad("right", "→", "Right")}
              down={pad("down", "↓", "Down")}
            />
            <Cross
              up={pad("triangle", "△", "Triangle")}
              left={pad("square", "□", "Square")}
              right={pad("circle", "○", "Circle")}
              down={pad("cross", "✕", "Cross")}
            />
          </div>
          <div className="flex justify-center gap-2">
            {pad("select", "SELECT", "Select")}
            {pad("ps", "PS", "PS")}
            {pad("start", "START", "Start")}
          </div>
        </section>
        <Card icon={Keyboard} title={t("play_keys")}>
          <dl className="grid grid-cols-[auto_1fr_auto_1fr] gap-x-4 gap-y-1">
            {KEY_NAMES.map(([key, button]) => (
              <div key={key} className="contents">
                <dt className="text-(--muted)">{key}</dt>
                <dd>{button}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-xs text-(--muted)">
            {padName ? t("play_pad_found", { name: padName }) : t("play_pad_none")}
          </p>
          <p className="mt-2 text-xs text-(--muted)">{t("play_menu_hint")}</p>
          <p className="mt-2 text-xs text-(--muted)">{t("play_picture_hint")}</p>
          <p className="mt-2 text-xs text-(--muted)">{t("play_new")}</p>
        </Card>
      </div>
      </div>
    </Page>
  );
}

function Cross(p: { up: ReactNode; left: ReactNode; right: ReactNode; down: ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-1">
      <span className="col-start-2">{p.up}</span>
      <span className="col-start-1">{p.left}</span>
      <span className="col-start-3">{p.right}</span>
      <span className="col-start-2">{p.down}</span>
    </div>
  );
}

/** Held as long as the finger or the mouse is. */
function PadKey({
  button,
  name,
  held,
  tell,
  off,
  children,
}: {
  button: PadButton;
  name: string;
  held: Set<PadButton>;
  /** After a change of `held`. */
  tell: () => void;
  off: boolean;
  children: ReactNode;
}) {
  const release = () => {
    held.delete(button);
    tell();
  };
  return (
    <button
      type="button"
      aria-label={name}
      tabIndex={-1}
      disabled={off}
      className="grid h-11 min-w-11 touch-none place-items-center rounded-xl bg-(--color-surface-3) px-3 font-medium select-none hover:bg-(--pill) active:bg-(--color-accent-solid) active:text-white disabled:opacity-50"
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        held.add(button);
        tell();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
    >
      {children}
    </button>
  );
}
