import { Camera, Circle, Gamepad2, Gauge, History, Maximize, Minimize, PictureInPicture2, SlidersHorizontal, Square, Volume2, VolumeX } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "../api";
import { type Pad, TouchController, useUpright } from "../Controller";
import { android, apple, keepScreenOn } from "../device";
import { duration, place } from "../format";
import { notify } from "../notices";
import { savedLook, saveLook } from "../picture";
import { t } from "../strings";
import { canRecord, Clip, drawTo, LONGEST, Replay } from "./clip";
import { Drawer, type Missing, type Tab } from "./Drawer";
import type { Capture } from "./GamePanel";
import { input } from "./input";
import { PsButton } from "./PsButton";
import { sawPicture } from "./SetUp";
import { currentPlayer, showIn, stop, useSession } from "./session";
import { savedSound, saveSound } from "./sound";

const NUMBERS = "ps3upload.numbers";
const REPLAYS = "ps3upload.replay";
const canFloat = !!document.pictureInPictureEnabled && "requestPictureInPicture" in HTMLVideoElement.prototype;
/** Held for so long, Esc leaves the full screen; shorter it is the PS3's. */
const LEAVE = 700;

interface Keys {
  lock?: (keys: string[]) => Promise<void>;
  unlock?: () => void;
}
const keys = (navigator as { keyboard?: Keys }).keyboard;

interface Seen {
  shown: number;
  came: number;
  rate: number;
  what: string;
  decoding: number;
  sound: number | null;
}

/** The picture with its bar and its settings on top. They go away while nobody moves the mouse. */
export function Stage({
  box,
  mine,
  pad,
  controls,
  game,
  children,
}: {
  /** All of it: its buttons and its picture. */
  box: RefObject<HTMLDivElement | null>;
  /** What plays is of the PS3 this page is about. */
  mine: boolean;
  /** For fingers: the controller is drawn on the full screen. */
  pad: Pad | null;
  controls?: ReactNode;
  /** What can be done with the game while it plays. */
  game?: (capture: Capture) => ReactNode;
  children: ReactNode;
}) {
  const { now } = useSession();
  const on = mine ? now : null;
  const screen = useRef<HTMLDivElement>(null);
  const [sound, setSound] = useState(savedSound);
  const [look, setLook] = useState(savedLook);
  const [numbers, setNumbers] = useState(() => localStorage.getItem(NUMBERS) === "1");
  const [full, setFull] = useState(false);
  const [awake, setAwake] = useState(true);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("picture");
  const [replays, setReplays] = useState(() => localStorage.getItem(REPLAYS) === "1");
  const replay = useRef<Replay | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [missing, setMissing] = useState<Missing>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [recorded, setRecorded] = useState(0);
  const sleep = useRef<ReturnType<typeof setTimeout>>(undefined);
  const state = on?.state ?? null;
  const size = on?.size ?? null;
  const player = on ? currentPlayer() : null;
  const playing = state !== null && state !== "connecting" && !!on?.picture && !!size;
  const upright = useUpright();
  const byTouch = full && !!pad;
  /** Upright the picture is at the top, and the controller has the rest. */
  const under = byTouch && upright;

  useEffect(() => (on && screen.current ? showIn(screen.current) : undefined), [!!on]);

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
    player?.setSound(sound);
    saveSound(sound);
  }, [player, sound]);
  useEffect(() => {
    player?.setLook(look);
    saveLook(look);
  }, [player, look]);
  useEffect(() => {
    if (!playing) setOpen(false);
    else if (on?.want === "remote") sawPicture();
  }, [playing]);

  // Floats over other programs, where the browser can do that.
  const [floats, setFloats] = useState<HTMLVideoElement | null>(null);
  const float = async () => {
    if (floats) return void document.exitPictureInPicture?.().catch(() => undefined);
    if (!player) return;
    const video = document.createElement("video");
    [video.muted, video.playsInline, video.srcObject] = [true, true, player.canvas.captureStream()];
    const end = () => {
      (video.srcObject as MediaStream | null)?.getTracks().forEach((track) => track.stop());
      video.srcObject = null;
      setFloats(null);
    };
    video.addEventListener("leavepictureinpicture", end, { once: true });
    try {
      await video.play();
      await video.requestPictureInPicture();
      setFloats(video);
    } catch {
      end();
      notify({ tone: "bad", title: t("float_failed") });
    }
  };
  // It may float since before this screen was opened again.
  useEffect(() => {
    const there = document.pictureInPictureElement;
    if (there instanceof HTMLVideoElement && !floats) {
      setFloats(there);
      there.addEventListener("leavepictureinpicture", () => setFloats(null), { once: true });
    }
  }, []);
  useEffect(() => {
    if (floats && !playing) void document.exitPictureInPicture?.().catch(() => undefined);
  }, [floats, playing]);

  // The browser lets the sound out only after a press.
  useEffect(() => {
    if (!on?.silent) return;
    const touched = () => currentPlayer()?.wake();
    window.addEventListener("pointerdown", touched, true);
    window.addEventListener("keydown", touched, true);
    return () => {
      window.removeEventListener("pointerdown", touched, true);
      window.removeEventListener("keydown", touched, true);
    };
  }, [on?.silent]);

  useEffect(() => {
    if (!playing || !player) return setSeen(null);
    let [before, at] = [player.shown, performance.now()];
    player.counted();
    const timer = setInterval(() => {
      const [time, count, came] = [performance.now(), player.shown, player.counted()];
      const s = (time - at) / 1000;
      setSeen({
        shown: Math.round((count - before) / s),
        came: Math.round(came.pictures / s),
        rate: (came.bytes * 8) / 1e6 / s,
        what: `${came.kind} ${came.size.w} × ${came.size.h}${player.canvas.width > came.size.w ? ` → ${player.canvas.width} × ${player.canvas.height}` : ""}`,
        decoding: came.decoding / Math.max(1, came.pictures),
        sound: came.sound && Math.round(came.sound.ms),
      });
      [before, at] = [count, time];
      setMissing(player.plain ? "all" : player.smart ? null : "smart");
    }, 1000);
    return () => clearInterval(timer);
  }, [player, playing]);

  // ---- the full screen

  const leave = useCallback(() => {
    setFull(false);
    keys?.unlock?.();
    if (document.fullscreenElement) void document.exitFullscreen();
  }, []);
  const enter = useCallback(() => {
    setFull(true);
    // An iPhone or iPad would put a cross of its own over L1 and L2: there it fills the window, as where there is no full screen.
    if (apple()) return;
    void box.current?.requestFullscreen?.({ navigationUI: "hide" }).then(() => keys?.lock?.(["Escape"]), () => undefined);
  }, []);
  useEffect(() => {
    let was = false;
    const changed = () => {
      const is = document.fullscreenElement === box.current;
      if (was && !is) leave();
      was = is;
    };
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, [leave]);
  // Back leaves the full screen, not the game.
  useEffect(() => {
    if (!full) return;
    history.pushState({ full: true }, "");
    const back = () => leave();
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      if ((history.state as { full?: boolean } | null)?.full) history.back();
    };
  }, [full, leave]);
  // A quick Esc belongs to the PS3 (it is Circle, unless somebody chose another key), a long one leaves. Where the browser keeps Esc for itself, it only leaves.
  useEffect(() => {
    if (!full) return;
    let held: ReturnType<typeof setTimeout> | undefined;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || open) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "keydown" && !e.repeat) {
        held = setTimeout(() => {
          held = undefined;
          leave();
        }, LEAVE);
      } else if (e.type === "keyup" && held) {
        clearTimeout(held);
        held = undefined;
        if (document.fullscreenElement && !keys?.lock) return;
        const esc = { code: "Escape", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, preventDefault: () => undefined };
        input.key({ ...esc, type: "keydown" });
        setTimeout(() => input.key({ ...esc, type: "keyup" }), 80);
      }
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    return () => {
      clearTimeout(held);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
    };
  }, [full, open, leave]);
  useEffect(() => {
    if (!on) leave();
  }, [!!on, leave]);
  // With fingers it plays on the full screen only: there is room for the controller.
  const fingers = !!pad;
  useEffect(() => {
    if (state === "connecting" && fingers) enter();
  }, [state === "connecting", fingers, enter]);
  useEffect(() => (state === "on" ? keepScreenOn() : undefined), [state === "on"]);
  useEffect(() => {
    android()?.play?.(full);
    return () => android()?.play?.(false);
  }, [full]);
  const toggleFull = () => (full ? leave() : enter());

  // ---- pictures and clips

  const save = async (what: Blob, done: string) => {
    try {
      notify({ tone: "good", title: done, body: place((await api.capture(what)).path) });
    } catch (e) {
      notify({ tone: "bad", title: errorText(e) || t("engine_gone") });
    }
  };
  const photo = () => {
    if (!player) return;
    // In the shape it is seen in: the points of the PS3's pictures are not square.
    const g = document.createElement("canvas").getContext("2d", { alpha: false })!;
    const height = Math.min(2160, Math.max(1080, player.canvas.height));
    [g.canvas.width, g.canvas.height] = [Math.round(height * player.shape), height];
    drawTo(g, player.canvas, player.shape);
    g.canvas.toBlob((png) => png && void save(png, t("play_photo_saved")));
  };
  const record = () => {
    if (clip) return clip.stop();
    if (!player) return;
    const heard = player.heard?.tap();
    const next = new Clip(heard?.stream ?? null);
    const draw = () => next.drawn(player.canvas, player.shape);
    draw();
    const undrawn = player.onDrawn(draw);
    setRecorded(0);
    setClip(next);
    void next.done
      .then((film) => save(film, t("play_clip_saved")))
      .catch(() => notify({ tone: "bad", title: t("play_clip_failed") }))
      .finally(() => {
        undrawn();
        heard?.end();
        setClip(null);
      });
  };
  useEffect(() => {
    if (!clip) return;
    const timer = setInterval(() => {
      const ms = Date.now() - clip.since;
      setRecorded(Math.floor(ms / 1000));
      if (ms > LONGEST) clip.stop();
    }, 500);
    return () => clearInterval(timer);
  }, [clip]);
  useEffect(() => {
    if (clip && !on) clip.stop();
  }, [clip, !on]);
  // Elsewhere nobody could stop it: what there is of it is saved.
  useEffect(() => (clip ? () => clip.stop() : undefined), [clip]);

  // Over a pause of the PS3 too: only the end of it all ends this.
  useEffect(() => {
    if (!replays || !player || !playing || !canRecord()) return;
    const heard = player.heard?.tap();
    const mine = new Replay(heard?.stream ?? null);
    replay.current = mine;
    const undrawn = player.onDrawn(() => mine.drawn(player.canvas, player.shape));
    return () => {
      replay.current = null;
      undrawn();
      mine.end();
      heard?.end();
    };
  }, [replays, player, playing]);
  const saveReplay = () =>
    void replay.current
      ?.save()
      .then((film) => save(film, t("replay_saved")))
      .catch(() => notify({ tone: "bad", title: t("play_clip_failed") }));
  const showNumbers = (to: boolean) => {
    setNumbers(to);
    localStorage.setItem(NUMBERS, to ? "1" : "0");
  };
  const openOn = (which: Tab) => {
    setOpen(!open || which !== tab);
    setTab(which);
  };

  const quiet = sound.muted || sound.volume === 0;
  const up = awake || open;
  const round = "grid size-10 shrink-0 place-items-center rounded-full bg-black/45 text-white backdrop-blur-md transition-colors hover:bg-black/70";
  return (
    <div
      ref={box}
      // As wide as the page, unless it gets too high for the window.
      style={full || !on ? undefined : { aspectRatio: playing ? (player?.shape ?? 16 / 9) : 16 / 9, width: `min(100%, calc(75dvh * ${playing ? (player?.shape ?? 16 / 9) : 16 / 9}))` }}
      // Under fingers that play, the bar would come up all the time: there a button opens it.
      onPointerMove={byTouch ? undefined : wake}
      onPointerDown={byTouch ? undefined : wake}
      onDoubleClick={(e) => playing && !byTouch && !(e.target as Element).closest("button, input, [role=dialog]") && toggleFull()}
      className={`overflow-hidden ${full ? "fixed inset-0 z-50" : on ? "relative mx-auto rounded-lg border border-(--glass-edge)" : "card w-full"} ${on ? "bg-black" : ""} ${playing && !up ? "cursor-none" : ""}`}
    >
      <div ref={screen} className={`absolute inset-x-0 overflow-hidden ${under ? "top-(--safe-top) h-[56.667vw]" : "inset-y-0"} ${playing ? "" : "invisible"}`} />
      {under ? <div className="absolute inset-x-0 top-(--safe-top) h-[56.667vw]">{children}</div> : children}
      {byTouch && state === "on" && (
        <TouchController {...pad} layout={under ? "under" : "over"} top="calc(var(--safe-top) + 56.667vw)" onMenu={() => (awake ? setAwake(false) : wake())} />
      )}
      {on?.silent && playing && (
        <button type="button" onClick={() => player?.wake()} className="absolute bottom-5 left-1/2 z-20 inline-flex min-h-11 -translate-x-1/2 items-center gap-2 rounded-full bg-white px-5 font-semibold text-black shadow-lg">
          <Volume2 size={18} aria-hidden /> {t("play_sound_on")}
        </button>
      )}
      {numbers && seen && (
        <p dir="ltr" className={`pointer-events-none absolute start-3 z-10 rounded-lg bg-black/55 px-2.5 py-1.5 text-[0.6875rem] text-white/90 tabular-nums ${up ? "top-16" : "top-3"}`}>
          {t("play_numbers_line", { shown: seen.shown, came: seen.came, rate: seen.rate.toFixed(1), what: seen.what })}
          {seen.decoding > 0 && ` · ${t("play_numbers_decoding", { ms: seen.decoding.toFixed(1) })}`}
          {seen.sound !== null && ` · ${t("play_numbers_sound", { ms: seen.sound })}`}
        </p>
      )}
      {on && (
        // Not reached by the keys that play.
        <div
          className={`absolute inset-x-0 top-0 z-20 flex items-center gap-2 bg-linear-to-b from-black/60 to-transparent p-3 pb-8 transition-opacity duration-300 ${full ? "ps-[max(0.75rem,env(safe-area-inset-left))] pe-[max(0.75rem,env(safe-area-inset-right))] pt-[calc(var(--safe-top)+0.75rem)]" : ""} ${(playing || byTouch) && !up ? "pointer-events-none opacity-0" : ""}`}
        >
          <span className="me-auto flex min-w-0 items-center gap-2 rounded-full bg-black/45 px-3.5 py-2 text-xs font-medium text-white backdrop-blur-md">
            <span className={`size-2 shrink-0 rounded-full ${state === "on" ? "bg-[#32d074]" : "bg-[#ffb340]"}`} />
            <span className="truncate">{on.console.name}</span>
            {seen && seen.shown > 0 && <span className="whitespace-nowrap text-white/70 tabular-nums max-sm:hidden">{t("play_rate", { count: seen.shown })}</span>}
          </span>
          {state === "on" && !byTouch && <PsButton className={round} />}
          {playing && on.want === "remote" && (
            <span className="flex items-center rounded-full bg-black/45 pe-4 backdrop-blur-md max-sm:pe-0">
              <button type="button" tabIndex={-1} aria-pressed={quiet} aria-label={t("play_mute")} title={t("play_mute")} onClick={() => setSound({ ...sound, muted: !quiet, volume: sound.volume || 1 })} className="grid size-10 place-items-center text-white">
                {quiet ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <input
                type="range"
                tabIndex={-1}
                aria-label={t("play_volume")}
                min={0}
                max={1}
                step={0.05}
                value={quiet ? 0 : sound.volume}
                onChange={(e) => setSound({ ...sound, volume: Number(e.target.value), muted: false })}
                onPointerUp={(e) => e.currentTarget.blur()}
                className="w-24 accent-white max-md:hidden"
              />
            </span>
          )}
          {playing && (
            <>
              <button type="button" tabIndex={-1} className={`${round} ${game ? "max-sm:hidden" : ""}`} aria-label={t("play_photo")} title={t("play_photo")} onClick={photo}>
                <Camera size={18} />
              </button>
              {canRecord() && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-pressed={!!clip}
                  className={clip ? "inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-black/60 px-3.5 text-xs font-medium text-white tabular-nums" : `${round} max-sm:hidden`}
                  aria-label={t(clip ? "play_record_stop" : "play_record")}
                  title={t(clip ? "play_record_stop" : "play_record")}
                  onClick={record}
                >
                  <Circle size={clip ? 13 : 18} className={clip ? "animate-pulse fill-[#ff453a] text-[#ff453a]" : ""} />
                  {clip && duration(recorded)}
                </button>
              )}
              {replays && canRecord() && (
                <button type="button" tabIndex={-1} className={`${round} max-sm:hidden`} aria-label={t("replay_save")} title={t("replay_save")} onClick={saveReplay}>
                  <History size={18} />
                </button>
              )}
              <button type="button" tabIndex={-1} className={`${round} max-md:hidden`} aria-label={t("play_numbers")} aria-pressed={numbers} title={t("play_numbers")} onClick={() => showNumbers(!numbers)}>
                <Gauge size={18} />
              </button>
              {canFloat && (
                <button type="button" tabIndex={-1} className={`${round} max-md:hidden`} aria-label={t("float")} aria-pressed={!!floats} title={t("float")} onClick={() => void float()}>
                  <PictureInPicture2 size={18} />
                </button>
              )}
              {game && (
                <button type="button" tabIndex={-1} className={round} aria-label={t("play_tab_game")} aria-expanded={open && tab === "game"} title={t("play_tab_game")} onClick={() => openOn("game")}>
                  <Gamepad2 size={18} />
                </button>
              )}
              <button type="button" tabIndex={-1} className={round} aria-label={t("play_settings")} aria-expanded={open && tab !== "game"} title={t("play_settings")} onClick={() => (open && tab !== "game" ? setOpen(false) : openOn(tab === "game" ? "picture" : tab))}>
                <SlidersHorizontal size={18} />
              </button>
            </>
          )}
          {(playing || byTouch) && (
            <button type="button" tabIndex={-1} className={round} aria-label={t(full ? "play_small" : "play_full")} title={full && keys?.lock ? t("play_hold_esc") : t(full ? "play_small" : "play_full")} onClick={toggleFull}>
              {full ? <Minimize size={18} /> : <Maximize size={18} />}
            </button>
          )}
          <button type="button" tabIndex={-1} onClick={() => stop()} className="inline-flex h-10 shrink-0 items-center gap-2 rounded-full bg-[#d7262e] px-4 text-sm font-semibold text-white hover:bg-[#e8383f]">
            <Square size={14} aria-hidden />
            {t("play_stop")}
          </button>
        </div>
      )}
      {open && (
        <Drawer
          look={look}
          missing={missing}
          onLook={setLook}
          sound={sound}
          onSound={setSound}
          numbers={numbers}
          onNumbers={showNumbers}
          tab={tab}
          onTab={setTab}
          game={game?.({
            photo,
            record: canRecord() ? record : null,
            recording: !!clip,
            replay: replays,
            onReplay: (to) => {
              setReplays(to);
              localStorage.setItem(REPLAYS, to ? "1" : "0");
            },
            saveReplay,
          })}
          controls={controls}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
