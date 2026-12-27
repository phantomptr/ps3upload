import {
  Camera,
  Gamepad2,
  Info,
  Keyboard,
  LayoutGrid,
  Link2,
  Maximize,
  Minimize,
  MonitorPlay,
  SlidersHorizontal,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import { type ComponentProps, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemotePairing } from "../api";
import { android, apple, keepScreenOn } from "../device";
import { place } from "../format";
import { notify } from "../notices";
import { DrawnController, TouchController, useTouchScreen, useUpright } from "../Controller";
import { KEYS, noTouch, padState, REST } from "../pad";
import { isWide, type Look, PLAIN, savedLook, saveLook, type Size } from "../picture";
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
  /** Of the PS3's picture; null before the first one. */
  const [size, setSize] = useState<Size | null>(null);
  const shown = !!size;
  const [inGame, setInGame] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [padName, setPadName] = useState<string | null>(null);
  const [pairing, setPairing] = useState<RemotePairing | null>(null);
  const [pairProblem, setPairProblem] = useState<string | null>(null);
  const [pairNote, setPairNote] = useState<string | null>(null);
  const [pairOpen, setPairOpen] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  const player = useRef<Player | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const touch = useRef(noTouch());
  const [sent, setSent] = useState<Uint8Array>(REST);
  const tell = useRef(() => {});

  const stop = useCallback(() => {
    const s = socket.current;
    socket.current = null;
    s?.close();
    player.current?.stop();
    player.current = null;
    Object.assign(touch.current, noTouch());
    setState("off");
    setSent(REST);
    setPicture(false);
    setSize(null);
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
    if (want !== "control" && screen.current) {
      player.current = new Player(screen.current, setSize, () => socket.current?.readyState === WebSocket.OPEN && socket.current.send("again"));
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
      send(padState(touch.current.held, pad, touch.current.sticks));
    };
    const everyFrame = () => {
      frame = requestAnimationFrame(everyFrame);
      look();
    };
    const send = (now: Uint8Array<ArrayBuffer>) => {
      if (now.join() !== last && socket.current?.readyState === WebSocket.OPEN) {
        last = now.join();
        setSent(now);
        socket.current.send(now);
      }
    };
    tell.current = look;
    everyFrame();
    const key = (e: KeyboardEvent) => {
      const button = KEYS[e.code];
      if (!button || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      if (e.type === "keydown") touch.current.held.add(button);
      else touch.current.held.delete(button);
      look();
    };
    // A key let go in another window is never heard of, and frames stop in a hidden one.
    const away = () => {
      Object.assign(touch.current, noTouch());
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

  const pad = { state: sent, touch: touch.current, tell: () => tell.current(), off: state !== "on" };
  const fingers = useTouchScreen(!!padName);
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
          screen={screen}
          player={player}
          state={state}
          want={want}
          picture={picture}
          size={size}
          name={console.name}
          pad={fingers ? pad : null}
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
            // The controller may cover the page, and with it why there is no picture.
            <Words>{note ?? t("play_on")}</Words>
          ) : (
            !shown && <Words busy={!inGame}>{t(inGame ? "play_in_game" : "play_waiting")}</Words>
          )}
          {shown && inGame && (
            <p className="absolute inset-x-0 bottom-0 z-10 bg-black/70 p-3 text-center text-white">{t("play_in_game")}</p>
          )}
        </Stage>

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <section className="card flex flex-col items-center gap-4 p-5 xl:sticky xl:top-5">
            {fingers ? (
              <p className="flex items-center gap-3 self-start text-(--muted)">
                <Gamepad2 size={20} aria-hidden className="shrink-0" />
                {t("play_touch_hint")}
              </p>
            ) : (
              <>
                <DrawnController {...pad} />
                <p className="text-center text-xs text-(--muted)">
                  {padName ? t("play_pad_found", { name: padName }) : t("play_pad_none")}
                </p>
              </>
            )}
          </section>

          <div className="flex min-w-0 flex-col gap-5">
            {state === "off" && (
              <Card icon={Link2} title={t("pair_title")}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-48 flex-1 text-sm text-(--muted)">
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
                      <kbd dir="ltr" className="rounded-md border border-(--color-border-strong) bg-(--color-surface-3) px-1.5 py-0.5 font-mono text-[0.6875rem]">
                        {key}
                      </kbd>
                    </dt>
                    <dd className="whitespace-nowrap">{button}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card icon={Info} title={t("play_ways")}>
              <div className="space-y-2 text-xs leading-relaxed text-(--muted)">
                <p>{t("play_picture_hint")}</p>
                <p>{t("play_menu_hint")}</p>
                <p>{t("play_edges")}</p>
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

/** How the picture is made larger and what its colours are like: seen at once, and kept. */
type Missing = "smart" | "all" | null;

function Tuning({ look, missing, onLook, onClose }: { look: Look; missing: Missing; onLook: (look: Look) => void; onClose: () => void }) {
  const slider = (key: "sharpen" | "brightness" | "contrast" | "colour", from: number) => (
    <label key={key} className="block">
      <span className="flex justify-between text-xs">
        {t(`look_${key}`)}
        <span className="text-white/60 tabular-nums">{look[key]}</span>
      </span>
      <input
        type="range"
        tabIndex={-1}
        min={from}
        max={from < 0 ? 50 : 100}
        value={look[key]}
        onChange={(e) => onLook({ ...look, [key]: Number(e.target.value) })}
        // The arrow keys belong to the PS3.
        onPointerUp={(e) => e.currentTarget.blur()}
        className="w-full accent-white"
      />
    </label>
  );
  return (
    <div role="group" aria-label={t("look_title")} className="absolute end-3 top-16 z-30 max-h-[calc(100%-5rem)] w-72 max-w-[calc(100%-1.5rem)] space-y-3 overflow-y-auto rounded-2xl bg-black/80 p-4 text-sm text-white backdrop-blur-md">
      {missing === "all" ? (
        <p className="text-xs">{t("look_plain")}</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1 rounded-full bg-white/10 p-1">
            {(["smart", "sharp", "off"] as const).map((enhance) => (
              <button
                key={enhance}
                type="button"
                tabIndex={-1}
                aria-pressed={look.enhance === enhance}
                onClick={() => onLook({ ...look, enhance })}
                className="min-h-8 rounded-full px-2 text-xs font-medium aria-pressed:bg-white aria-pressed:text-black"
              >
                {t(`look_${enhance}`)}
              </button>
            ))}
          </div>
          <p className="text-xs text-white/65">{t(look.enhance === "smart" && missing ? "look_slow" : `look_${look.enhance}_about`)}</p>
          <label className="block" title={t("look_motion_about")}>
            <span className="flex items-center justify-between gap-3 text-xs">
              {t("look_motion")}
              <input
                type="checkbox"
                tabIndex={-1}
                checked={look.motion}
                onChange={(e) => onLook({ ...look, motion: e.target.checked })}
                onPointerUp={(e) => e.currentTarget.blur()}
                className="size-4 accent-white"
              />
            </span>
          </label>
          {look.enhance !== "off" && slider("sharpen", 0)}
          {(["brightness", "contrast", "colour"] as const).map((key) => slider(key, -50))}
        </>
      )}
      <div className="flex justify-between">
        <button type="button" tabIndex={-1} className="min-h-8 rounded-full px-3 text-xs hover:bg-white/15" onClick={() => onLook(PLAIN)}>
          {t("look_reset")}
        </button>
        <button type="button" tabIndex={-1} className="min-h-8 rounded-full bg-white/15 px-3 text-xs hover:bg-white/25" onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </div>
  );
}

const VOLUME = "ps3upload.volume";
const savedVolume = () => {
  const saved = Number.parseFloat(localStorage.getItem(VOLUME) ?? "1");
  return saved >= 0 && saved <= 1 ? saved : 1;
};

/** The picture, with its controls on top of it. They go away while nobody moves the mouse. */
function Stage({
  screen,
  player,
  state,
  want,
  picture,
  size,
  name,
  pad,
  onStop,
  children,
}: {
  /** Where the picture goes. */
  screen: RefObject<HTMLDivElement | null>;
  player: RefObject<Player | null>;
  state: State;
  want: Want;
  picture: boolean;
  size: Size | null;
  name: string;
  /** For fingers: the controller is drawn on the full screen. */
  pad: ComponentProps<typeof DrawnController> | null;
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
  const playing = state === "on" && picture && !!size;
  const [look, setLook] = useState(savedLook);
  const [tuning, setTuning] = useState(false);
  /** What the device cannot do. */
  const [missing, setMissing] = useState<Missing>(null);
  const upright = useUpright();
  const byTouch = full && !!pad;
  /** Upright the picture is at the top, and the controller has the rest. */
  const under = byTouch && upright;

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
    player.current?.setLook(look);
    saveLook(look);
  }, [player, look, state]);
  useEffect(() => {
    if (!playing) setTuning(false);
  }, [playing]);

  useEffect(() => {
    if (!playing) return;
    let before = player.current?.shown ?? 0;
    let at = performance.now();
    const timer = setInterval(() => {
      const [now, count] = [performance.now(), player.current?.shown ?? 0];
      setRate(Math.round(((count - before) * 1000) / (now - at)));
      [before, at] = [count, now];
      setMissing(player.current?.plain ? "all" : player.current?.smart === false ? "smart" : null);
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
  // With fingers it plays on the full screen only: there is room for the controller.
  const fingers = !!pad;
  useEffect(() => {
    if (state !== "connecting" || !fingers) return;
    setFull(true);
    if (!apple()) void box.current?.requestFullscreen?.().catch(() => undefined);
  }, [state, fingers]);
  useEffect(() => (state === "on" ? keepScreenOn() : undefined), [state]);
  useEffect(() => {
    android()?.play?.(full);
    return () => android()?.play?.(false);
  }, [full]);
  /** An iPhone or iPad would put a cross of its own over L1 and L2: there it fills the window, as where there is no
   *  full screen. */
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (full) setFull(false);
    else if (box.current?.requestFullscreen && !apple()) void box.current.requestFullscreen().catch(() => setFull(true));
    else setFull(true);
  };

  const photo = () =>
    player.current?.canvas.toBlob(async (png) => {
      if (!png) return;
      try {
        notify({ tone: "good", title: t("play_photo_saved"), body: place((await api.capture(png)).path) });
      } catch (e) {
        notify({ tone: "bad", title: errorText(e) || t("engine_gone") });
      }
    });

  const round =
    "grid size-10 shrink-0 place-items-center rounded-full bg-black/45 text-white backdrop-blur-md transition-colors hover:bg-black/70";
  // As wide as the page, unless it gets too high for the window. In the picture's own shape nothing is cut off.
  const shape = playing && !isWide(size) ? size.w / size.h : 16 / 9;
  return (
    <div
      ref={box}
      style={full ? undefined : { aspectRatio: shape, width: `min(100%, calc(75dvh * ${shape}))` }}
      // Under fingers that play, the bar would come up all the time: there a button opens it.
      onPointerMove={byTouch ? undefined : wake}
      onPointerDown={byTouch ? undefined : wake}
      className={`overflow-hidden ${full ? "fixed inset-0 z-50 bg-black" : `relative mx-auto border border-(--glass-edge) ${playing ? "rounded-lg" : "min-h-64 w-full rounded-(--radius-panel)"}`} ${playing ? "bg-black" : "waves"} ${playing && !awake ? "cursor-none" : ""} ${state === "off" ? "grid place-items-center max-sm:aspect-auto!" : ""}`}
    >
      <div ref={screen} className={`absolute inset-x-0 ${under ? "top-(--safe-top) h-[56.667vw]" : "inset-y-0"} ${playing ? "" : "invisible"}`} />
      {under ? <div className="absolute inset-x-0 top-(--safe-top) h-[56.667vw]">{children}</div> : children}
      {byTouch && state === "on" && (
        <TouchController
          {...pad}
          layout={under ? "under" : "over"}
          top="calc(var(--safe-top) + 56.667vw)"
          onMenu={() => (awake ? setAwake(false) : wake())}
        />
      )}
      {state !== "off" && (
        // Not reached by the keys that play.
        <div
          className={`absolute inset-x-0 top-0 z-20 flex items-center gap-2 bg-linear-to-b from-black/60 to-transparent p-3 pb-8 transition-opacity duration-300 ${full ? "ps-[max(0.75rem,env(safe-area-inset-left))] pe-[max(0.75rem,env(safe-area-inset-right))] pt-[calc(var(--safe-top)+0.75rem)]" : ""} ${(playing || byTouch) && !awake ? "pointer-events-none opacity-0" : ""}`}
        >
          <span className="me-auto flex min-w-0 items-center gap-2 rounded-full bg-black/45 px-3.5 py-2 text-xs font-medium text-white backdrop-blur-md">
            <span className={`size-2 shrink-0 rounded-full ${state === "on" ? "bg-[#32d074]" : "bg-[#ffb340]"}`} />
            <span className="truncate">{name}</span>
            {playing && rate > 0 && <span className="whitespace-nowrap text-white/70 tabular-nums max-sm:hidden">{t("play_rate", { count: rate })}</span>}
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
          {(playing || byTouch) && (
            <>
              <button type="button" tabIndex={-1} disabled={!playing} className={`${round} disabled:hidden`} aria-label={t("look_title")} aria-expanded={tuning} title={t("look_title")} onClick={() => setTuning(!tuning)}>
                <SlidersHorizontal size={18} />
              </button>
              <button type="button" tabIndex={-1} disabled={!playing} className={`${round} disabled:hidden`} aria-label={t("play_photo")} title={t("play_photo")} onClick={photo}>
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
            className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-[#d7262e] px-4 text-sm font-semibold text-white hover:bg-[#e8383f]"
          >
            <Square size={14} aria-hidden />
            {t("play_stop")}
          </button>
        </div>
      )}
      {tuning && <Tuning look={look} missing={missing} onLook={setLook} onClose={() => setTuning(false)} />}
    </div>
  );
}
