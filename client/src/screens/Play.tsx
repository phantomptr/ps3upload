import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Gamepad2,
  Info,
  Keyboard,
  LayoutGrid,
  Link2,
  Maximize,
  Minimize,
  MonitorPlay,
  Square,
  Triangle,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemotePairing } from "../api";
import { notify } from "../notices";
import { type Button as PadButton, KEYS, padState } from "../pad";
import { Player, readMenu, readPacket } from "../stream";
import { t } from "../strings";
import { Button, Card, Confirm, Notice, Page, Spinner } from "../ui";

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
  const [want, setWant] = useState<Want>("menu");
  const [picture, setPicture] = useState(false);
  const [shown, setShown] = useState(false);
  const [inGame, setInGame] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [padName, setPadName] = useState<string | null>(null);
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [pairProblem, setPairProblem] = useState<string | null>(null);
  const [pairNote, setPairNote] = useState<string | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const player = useRef<Player | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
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
      setNote(t(isSecureContext ? "play_no_picture" : "play_not_secure"));
      return;
    }
    setWant(want);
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

  const refreshPairing = useCallback(async () => {
    try {
      setPairing(await api.remotePairing(console.id));
      setPairProblem(null);
    } catch (e) {
      setPairProblem(errorText(e));
    }
  }, [console.id]);

  useEffect(() => void refreshPairing(), [refreshPairing]);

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

  const pad = (button: PadButton, label: ReactNode, name: string, look?: string) => (
    <PadKey key={button} button={button} name={name} look={look} held={held.current} tell={() => tell.current()} off={state !== "on"}>
      {label}
    </PadKey>
  );
  const ways = [
    { want: "remote", icon: MonitorPlay, label: t("play_picture") },
    { want: "menu", icon: LayoutGrid, label: t("play_menu") },
    { want: "control", icon: Gamepad2, label: t("play_control") },
  ] as const satisfies { want: Want; icon: unknown; label: string }[];
  // The best that works here comes first.
  const best = pairing?.paired && Player.works() ? "remote" : "menu";

  return (
    <Page icon={MonitorPlay} title={t("nav_play")} about={t("play_body")}>
      <div className="flex flex-col gap-5">
        {note && <Notice>{note}</Notice>}

        <Stage
          canvas={canvas}
          player={player}
          state={state}
          want={want}
          picture={picture}
          shown={shown}
          name={console.name}
          onStop={stop}
        >
          {state === "off" ? (
            <div className="relative z-10 flex flex-col items-center gap-6 px-5 py-10 text-center text-white">
              <div>
                <p className="text-2xl font-bold tracking-[-0.02em] sm:text-3xl">{console.name}</p>
                <p className="mt-1.5 text-white/75">{t(`play_way_${best}`)}</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2.5">
                {ways
                  .toSorted((a, b) => Number(b.want === best) - Number(a.want === best))
                  .map((w) => (
                    <button
                      key={w.want}
                      type="button"
                      onClick={() => start(w.want)}
                      className={`inline-flex min-h-11 items-center gap-2.5 rounded-full px-6 font-semibold transition-colors ${
                        w.want === best ? "bg-white text-[#0d2f66] hover:bg-white/90" : "bg-white/15 hover:bg-white/25"
                      }`}
                    >
                      <w.icon size={17} aria-hidden />
                      {w.label}
                    </button>
                  ))}
              </div>
            </div>
          ) : state === "connecting" ? (
            <Words busy>{t(want === "remote" ? "play_connecting_remote" : "play_connecting")}</Words>
          ) : !picture ? (
            <Words>{t("play_on")}</Words>
          ) : (
            !shown && <Words busy={!inGame}>{t(inGame ? "play_in_game" : "play_waiting")}</Words>
          )}
          {shown && inGame && (
            <p className="absolute inset-x-0 bottom-0 z-10 bg-black/70 p-3 text-center text-white">{t("play_in_game")}</p>
          )}
        </Stage>

        <div className="grid items-start gap-5 lg:grid-cols-2">
          <section aria-label={t("play_buttons")} className="card flex flex-col gap-5 p-5">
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
                up={pad("up", <ChevronUp size={20} />, "Up")}
                left={pad("left", <ChevronLeft size={20} />, "Left")}
                right={pad("right", <ChevronRight size={20} />, "Right")}
                down={pad("down", <ChevronDown size={20} />, "Down")}
              />
              <Cross
                up={pad("triangle", <Triangle size={18} />, "Triangle", "rounded-full text-[#3fbf9b]")}
                left={pad("square", <Square size={18} />, "Square", "rounded-full text-[#d97bb8]")}
                right={pad("circle", <Circle size={18} />, "Circle", "rounded-full text-[#ef6b63]")}
                down={pad("cross", <X size={21} />, "Cross", "rounded-full text-[#6f9df2]")}
              />
            </div>
            <div className="flex justify-center gap-2">
              {pad("select", "SELECT", "Select", "rounded-full text-xs")}
              {pad("ps", "PS", "PS", "rounded-full text-xs")}
              {pad("start", "START", "Start", "rounded-full text-xs")}
            </div>
            <p className="text-center text-xs text-(--muted)">
              {padName ? t("play_pad_found", { name: padName }) : t("play_pad_none")}
            </p>
          </section>

          <div className="flex min-w-0 flex-col gap-5">
            {state === "off" && (
              <Card icon={Link2} title={t("pair_title")}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 text-sm text-(--muted)">
                    {pairing ? (
                      <>
                        <p>{t(pairing.paired ? "pair_count" : "pair_none", { count: pairing.paired })}</p>
                        {(pairing.free > 0 || pairing.missing === 0) && (
                          <p className="text-xs">{t("pair_free", { count: pairing.free })}</p>
                        )}
                      </>
                    ) : pairProblem ? (
                      <p className="break-words">{pairProblem}</p>
                    ) : (
                      <p>{t("checking")}</p>
                    )}
                  </div>
                  {pairing && pairing.free > 0 && (
                    <Button
                      look={pairing.paired === 0 ? "primary" : "plain"}
                      icon={<Link2 size={16} />}
                      onClick={() => setPairOpen(true)}
                    >
                      {t(pairing.paired === 0 ? "pair_go" : "pair_again")}
                    </Button>
                  )}
                  {!pairing && pairProblem && (
                    <Button onClick={() => void refreshPairing()}>{t("retry")}</Button>
                  )}
                </div>
                {pairing?.free === 0 && (
                  <p className="mt-2 text-xs text-(--warn)">
                    {t(pairing.missing > 0 ? "pair_no_places" : "pair_no_free")}
                  </p>
                )}
                {pairNote && (
                  <div className="mt-3">
                    <Notice>{pairNote}</Notice>
                  </div>
                )}
              </Card>
            )}
            <Card icon={Keyboard} title={t("play_keys")}>
              <dl className="grid grid-cols-[auto_1fr_auto_1fr] items-center gap-x-3 gap-y-2">
                {KEY_NAMES.map(([key, button]) => (
                  <div key={key} className="contents">
                    <dt>
                      <kbd className="rounded-md border border-(--color-border-strong) bg-(--color-surface-3) px-1.5 py-0.5 font-mono text-[0.6875rem]">
                        {key}
                      </kbd>
                    </dt>
                    <dd>{button}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card icon={Info} title={t("play_ways")}>
              <div className="space-y-2 text-xs leading-relaxed text-(--muted)">
                <p>{t("play_picture_hint")}</p>
                <p>{t("play_menu_hint")}</p>
                <p>{t("play_new")}</p>
              </div>
            </Card>
          </div>
        </div>
      </div>

      {pairOpen && (
        <Confirm
          title={t("pair_ask")}
          body={t("pair_body")}
          yes={t("pair_yes")}
          onClose={() => setPairOpen(false)}
          onYes={async () => {
            const result = await api.pairRemotePlay(console.id);
            setPairing(result.pairing);
            setPairNote(t(result.restarted ? "pair_restarted" : "pair_restart_manual"));
          }}
        />
      )}
    </Page>
  );
}

function Words({ busy, children }: { busy?: boolean; children: ReactNode }) {
  return (
    <p role="status" className="absolute inset-0 z-10 flex items-center justify-center gap-3 px-8 text-center text-white">
      {busy && <Spinner />}
      {children}
    </p>
  );
}

const VOLUME = "ps3upload.volume";
const savedVolume = () => {
  const saved = Number.parseFloat(localStorage.getItem(VOLUME) ?? "1");
  return saved >= 0 && saved <= 1 ? saved : 1;
};

/** The picture, with its controls on top of it. They go away while nobody moves the mouse. */
function Stage({
  canvas,
  player,
  state,
  want,
  picture,
  shown,
  name,
  onStop,
  children,
}: {
  canvas: RefObject<HTMLCanvasElement | null>;
  player: RefObject<Player | null>;
  state: State;
  want: Want;
  picture: boolean;
  shown: boolean;
  name: string;
  onStop: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [volume, setVolume] = useState(savedVolume);
  const [muted, setMuted] = useState(false);
  const [full, setFull] = useState(false);
  const [awake, setAwake] = useState(true);
  const [rate, setRate] = useState(0);
  const sleep = useRef<ReturnType<typeof setTimeout>>(undefined);
  const playing = state === "on" && picture && shown;

  const wake = useCallback(() => {
    setAwake(true);
    clearTimeout(sleep.current);
    sleep.current = setTimeout(() => setAwake(false), 3000);
  }, []);
  useEffect(() => {
    wake();
    return () => clearTimeout(sleep.current);
  }, [wake, playing]);

  useEffect(() => {
    player.current?.setVolume(muted ? 0 : volume);
  }, [player, volume, muted, state]);

  useEffect(() => {
    if (!playing) return;
    let before = player.current?.shown ?? 0;
    let at = performance.now();
    const timer = setInterval(() => {
      const [now, count] = [performance.now(), player.current?.shown ?? 0];
      setRate(Math.round(((count - before) * 1000) / (now - at)));
      [before, at] = [count, now];
    }, 1000);
    return () => clearInterval(timer);
  }, [player, playing]);

  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  useEffect(() => {
    if (state !== "off") return;
    setFull(false);
    if (document.fullscreenElement) void document.exitFullscreen();
  }, [state]);
  /** iPhone has no full screen for this: then it fills the window. */
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (box.current?.requestFullscreen) void box.current.requestFullscreen().catch(() => setFull(true));
    else setFull(!full);
  };

  const photo = () =>
    canvas.current?.toBlob(async (png) => {
      if (!png) return;
      try {
        notify({ tone: "good", title: t("play_photo_saved"), body: (await api.capture(png)).path });
      } catch (e) {
        notify({ tone: "bad", title: errorText(e) || t("engine_gone") });
      }
    });

  const round =
    "grid size-10 shrink-0 place-items-center rounded-full bg-black/45 text-white backdrop-blur-md transition-colors hover:bg-black/70";
  return (
    <div
      ref={box}
      onPointerMove={wake}
      onPointerDown={wake}
      className={`relative overflow-hidden ${full ? "fixed inset-0 z-50 bg-black" : "aspect-video max-h-[70vh] min-h-64 w-full rounded-(--radius-panel) border border-(--glass-edge)"} ${playing ? "bg-black" : "waves"} ${playing && !awake ? "cursor-none" : ""} ${state === "off" ? "grid place-items-center max-sm:aspect-auto" : ""}`}
    >
      <canvas
        ref={canvas}
        width={480}
        height={272}
        className={`absolute inset-0 size-full object-contain ${playing ? "" : "invisible"}`}
      />
      {children}
      {state !== "off" && (
        // Not reached by the keys that play.
        <div
          className={`absolute inset-x-0 top-0 z-20 flex flex-wrap items-center gap-2 bg-linear-to-b from-black/60 to-transparent p-3 pb-8 transition-opacity duration-300 ${playing && !awake ? "opacity-0" : ""}`}
        >
          <span className="me-auto flex min-w-0 items-center gap-2 rounded-full bg-black/45 px-3.5 py-2 text-xs font-medium text-white backdrop-blur-md">
            <span className={`size-2 shrink-0 rounded-full ${state === "on" ? "bg-[#32d074]" : "bg-[#ffb340]"}`} />
            <span className="truncate">{name}</span>
            {playing && <span className="text-white/70 tabular-nums">{t("play_rate", { count: rate })}</span>}
          </span>
          {playing && want === "remote" && (
            <span className="flex items-center rounded-full bg-black/45 pe-4 backdrop-blur-md max-sm:pe-0">
              <button
                type="button"
                tabIndex={-1}
                aria-pressed={muted}
                aria-label={t("play_mute")}
                title={t("play_mute")}
                onClick={() => setMuted(!muted)}
                className="grid size-10 place-items-center text-white"
              >
                {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <input
                type="range"
                tabIndex={-1}
                aria-label={t("play_volume")}
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  setMuted(false);
                  setVolume(Number(e.target.value));
                  localStorage.setItem(VOLUME, e.target.value);
                }}
                onPointerUp={(e) => e.currentTarget.blur()}
                className="w-24 accent-white max-sm:hidden"
              />
            </span>
          )}
          {playing && (
            <>
              <button type="button" tabIndex={-1} className={round} aria-label={t("play_photo")} title={t("play_photo")} onClick={photo}>
                <Camera size={18} />
              </button>
              <button
                type="button"
                tabIndex={-1}
                className={round}
                aria-label={t(full ? "play_small" : "play_full")}
                title={t(full ? "play_small" : "play_full")}
                onClick={toggleFull}
              >
                {full ? <Minimize size={18} /> : <Maximize size={18} />}
              </button>
            </>
          )}
          <button
            type="button"
            tabIndex={-1}
            onClick={onStop}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-[#d7262e] px-4 text-sm font-semibold text-white hover:bg-[#e8383f]"
          >
            <Square size={14} aria-hidden />
            {t("play_stop")}
          </button>
        </div>
      )}
    </div>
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
  look = "rounded-xl",
  held,
  tell,
  off,
  children,
}: {
  button: PadButton;
  name: string;
  look?: string;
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
      className={`grid h-12 min-w-12 touch-none place-items-center border border-(--glass-edge) bg-(--color-surface-3) px-3 font-medium shadow-(--shadow-1) transition-[scale] select-none hover:bg-(--pill) active:scale-95 active:bg-(--color-accent-solid) active:text-white disabled:opacity-50 ${look}`}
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
