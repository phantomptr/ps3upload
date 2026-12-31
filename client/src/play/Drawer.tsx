import { Gamepad2, Keyboard, type LucideIcon, MonitorPlay, Volume2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { type Fit, type Look, PLAIN } from "../picture";
import { type Key, t } from "../strings";
import { pauseInput } from "./input";
import { BUFFERS, type SoundWish } from "./sound";

/** What this device cannot do. */
export type Missing = "smart" | "all" | null;
export type Tab = "game" | "picture" | "sound" | "controls";
const TABS: [Tab, LucideIcon][] = [
  ["game", Gamepad2],
  ["picture", MonitorPlay],
  ["sound", Volume2],
  ["controls", Keyboard],
];

export function Choice<T extends string | number>({ name, value, of, onChange }: { name: string; value: T; of: [T, string][]; onChange: (to: T) => void }) {
  return (
    <div role="radiogroup" aria-label={name} className="flex gap-1 rounded-2xl bg-white/10 p-1">
      {of.map(([one, label]) => (
        <button
          key={one}
          type="button"
          role="radio"
          aria-checked={one === value}
          onClick={() => onChange(one)}
          className="min-h-9 min-w-0 flex-1 rounded-xl px-1.5 text-xs font-medium hover:bg-white/10 aria-checked:bg-white aria-checked:text-black"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Slider({ label, value, min = 0, max = 100, step = 1, shown = `${value}`, onChange }: { label: string; value: number; min?: number; max?: number; step?: number; shown?: string; onChange: (to: number) => void }) {
  return (
    <label className="block">
      <span className="flex justify-between text-xs">
        {label}
        <span className="text-white/60 tabular-nums">{shown}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-white" />
    </label>
  );
}

export function Switch({ label, about, on, onChange }: { label: string; about?: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4">
      <span className="min-w-0">
        <span className="block text-xs">{label}</span>
        {about && <span className="mt-0.5 block text-xs text-white/60">{about}</span>}
      </span>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4.5 shrink-0 accent-white" />
    </label>
  );
}

const Part = ({ title, children }: { title: Key; children: ReactNode }) => (
  <section className="space-y-2.5">
    <h3 className="text-xs font-semibold text-white/60">{t(title)}</h3>
    {children}
  </section>
);

/** Everything about the picture, the sound and the controls, beside the picture. Meanwhile the PS3 hears of no button. */
export function Drawer(p: {
  look: Look;
  missing: Missing;
  onLook: (look: Look) => void;
  sound: SoundWish;
  onSound: (sound: SoundWish) => void;
  numbers: boolean;
  onNumbers: (on: boolean) => void;
  /** The settings of keys and controllers. */
  controls?: ReactNode;
  game?: ReactNode;
  tab: Tab;
  onTab: (tab: Tab) => void;
  onClose: () => void;
}) {
  const { tab, onTab: setTab } = p;
  const box = useRef<HTMLDivElement>(null);
  const { look, onLook, sound, onSound } = p;
  const close = useRef(p.onClose);
  close.current = p.onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    pauseInput("drawer", true);
    const key = (e: KeyboardEvent) => {
      // A window over this one closes first.
      if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    // Not before the others: who waits for a key in here takes its Esc first.
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      pauseInput("drawer", false);
      before?.focus?.();
    };
  }, []);
  const tone = (key: "brightness" | "contrast" | "colour") => <Slider key={key} label={t(`look_${key}`)} min={-50} max={50} value={look[key]} onChange={(to) => onLook({ ...look, [key]: to })} />;
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-label={t("play_settings")}
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute inset-y-0 end-0 z-30 flex w-[min(22.5rem,100%)] flex-col bg-[#111216]/95 pt-[env(safe-area-inset-top)] pe-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] text-sm text-white outline-none! backdrop-blur-xl"
    >
      <div className="flex items-center gap-1 p-3">
        <div role="tablist" className="flex min-w-0 flex-1 gap-1">
          {TABS.filter(([one]) => (one !== "controls" && one !== "game") || p[one]).map(([one, Icon]) => (
            <button
              key={one}
              type="button"
              role="tab"
              aria-selected={tab === one}
              onClick={() => setTab(one)}
              className="flex min-h-10 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-white/70 hover:bg-white/10 aria-selected:bg-white/15 aria-selected:text-white"
            >
              <Icon size={15} aria-hidden className="shrink-0 max-sm:hidden" />
              <span className="truncate">{t(`play_tab_${one}`)}</span>
            </button>
          ))}
        </div>
        <button type="button" onClick={p.onClose} aria-label={t("close")} title={t("close")} className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-white/15">
          <X size={18} />
        </button>
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 pb-6">
        {tab === "picture" && (
          <>
            {p.missing === "all" ? (
              <p className="text-xs">{t("look_plain")}</p>
            ) : (
              <>
                <Part title="look_title">
                  <Choice name={t("look_title")} value={look.enhance} of={(["smart", "sharp", "off", "pixels"] as const).map((e) => [e, t(`look_${e}`)])} onChange={(enhance) => onLook({ ...look, enhance })} />
                  <p className="text-xs text-white/60">{t(look.enhance === "smart" && p.missing ? "look_slow" : `look_${look.enhance}_about`)}</p>
                  {(look.enhance === "smart" || look.enhance === "sharp") && <Slider label={t("look_sharpen")} value={look.sharpen} onChange={(sharpen) => onLook({ ...look, sharpen })} />}
                  {(look.enhance === "smart" || look.enhance === "sharp") && <Switch label={t("look_compare")} about={t("look_compare_about")} on={!!look.compare} onChange={(compare) => onLook({ ...look, compare })} />}
                </Part>
                <Switch label={t("look_motion")} about={t("look_motion_about")} on={look.motion} onChange={(motion) => onLook({ ...look, motion })} />
                <Part title="play_tab_colours">{(["brightness", "contrast", "colour"] as const).map(tone)}</Part>
              </>
            )}
            <Part title="play_fit">
              <Choice<Fit> name={t("play_fit")} value={look.fit} of={(["fit", "fill", "stretch"] as const).map((f) => [f, t(`play_fit_${f}`)])} onChange={(fit) => onLook({ ...look, fit })} />
            </Part>
            <Switch label={t("play_numbers")} on={p.numbers} onChange={p.onNumbers} />
            <button type="button" className="min-h-9 rounded-full bg-white/10 px-4 text-xs hover:bg-white/20" onClick={() => onLook(PLAIN)}>
              {t("look_reset")}
            </button>
          </>
        )}
        {tab === "sound" && (
          <>
            <Slider label={t("play_volume")} value={Math.round(sound.volume * 100)} step={5} shown={sound.muted ? t("play_mute") : `${Math.round(sound.volume * 100)} %`} onChange={(v) => onSound({ ...sound, volume: v / 100, muted: false })} />
            <Switch label={t("play_mute")} on={sound.muted} onChange={(muted) => onSound({ ...sound, muted })} />
            <Part title="play_buffer">
              <Choice name={t("play_buffer")} value={sound.buffer} of={BUFFERS.map((b) => [b, t(`play_buffer_${b}`)])} onChange={(buffer) => onSound({ ...sound, buffer })} />
              <p className="text-xs text-white/60">{t("play_buffer_about")}</p>
            </Part>
          </>
        )}
        {tab === "controls" && p.controls}
        {tab === "game" && p.game}
      </div>
    </div>
  );
}
