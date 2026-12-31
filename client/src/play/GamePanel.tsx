import { Camera, Circle, Gamepad2, History, Play, Search, Square } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api, type Console, type FanChoice } from "../api";
import { find, type Item, libraryCards, useItems } from "../library";
import { Picture } from "../screens/Games";
import { runs } from "../screens/GamePage";
import type { Starter } from "../starter";
import type { Live } from "../status";
import { t } from "../strings";
import { ActionError, Spinner, useAction } from "../ui";
import { Choice, Switch } from "./Drawer";

export interface Capture {
  photo: () => void;
  /** `null`: this browser cannot record. */
  record: (() => void) | null;
  recording: boolean;
  /** Records all the time, for the last half minute. */
  replay: boolean;
  onReplay: (on: boolean) => void;
  saveReplay: () => void;
}

const FANS = ["auto", "quiet", "balanced", "cool"] as const;
const TILE = "flex min-h-16 flex-1 flex-col items-center justify-center gap-1.5 rounded-2xl bg-white/10 px-2 py-2.5 text-center text-xs font-medium hover:bg-white/20 disabled:opacity-50";

/** The game, beside its picture: what runs, how warm it gets, another one, and keeping what is seen. */
export function GamePanel({ console, live, starter, capture }: { console: Console; live: Live; starter: Starter; capture: Capture }) {
  const { status } = live;
  const { items } = useItems(console.id);
  const [words, setWords] = useState("");
  const fan = useAction();
  const cards = libraryCards(items ?? []);
  const running = status?.running;
  const game = running?.state === "game" ? cards.find((g) => runs(g, status)) : undefined;
  const others = find(cards, words).filter((g) => g !== game && startable(g));
  const { cpu_c, rsx_c, fan_percent } = status?.sensors ?? {};
  const keep = (choice: FanChoice) =>
    fan.run(async () => {
      live.change({ fan: (await api.fan(console.id, choice)).fan });
      await live.refresh();
    });
  return (
    <>
      <section className="flex items-center gap-3">
        <span className="grid aspect-[320/176] w-24 shrink-0 place-items-center overflow-hidden rounded-xl bg-white/10">
          {game ? <Picture key={game.picture} cover src={game.picture} or={game.orPicture} disc={game.group === "disc"} /> : <Gamepad2 size={24} aria-hidden className="text-white/60" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-white/60">{t("now_title")}</p>
          <p className="line-clamp-2 font-semibold">{running?.state === "game" ? (running.title ?? game?.title ?? t("now_unknown")) : t("panel_menu")}</p>
          {(cpu_c != null || rsx_c != null) && (
            <p className="mt-0.5 text-xs text-white/60 tabular-nums">{t("cool_now", { degrees: Math.max(cpu_c ?? 0, rsx_c ?? 0), fan: fan_percent ?? "–" })}</p>
          )}
        </div>
      </section>
      {starter.can && running?.state === "game" && (
        <button type="button" disabled={starter.closing} onClick={starter.close} className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-full bg-white/10 px-4 text-xs font-medium hover:bg-white/20 disabled:opacity-50">
          {starter.closing ? <Spinner /> : <Square size={13} fill="currentColor" aria-hidden />}
          {t("game_close")}
        </button>
      )}

      <Part title={t("panel_keep")}>
        <div className="flex gap-2">
          <button type="button" className={TILE} onClick={capture.photo}>
            <Camera size={18} aria-hidden />
            {t("play_photo")}
          </button>
          {capture.record && (
            <button type="button" className={TILE} aria-pressed={capture.recording} onClick={capture.record}>
              <Circle size={18} aria-hidden className={capture.recording ? "animate-pulse fill-[#ff453a] text-[#ff453a]" : ""} />
              {t(capture.recording ? "play_record_stop" : "play_record")}
            </button>
          )}
          {capture.record && capture.replay && (
            <button type="button" className={TILE} onClick={capture.saveReplay}>
              <History size={18} aria-hidden />
              {t("replay_save")}
            </button>
          )}
        </div>
        {capture.record && <Switch label={t("replay_title")} about={t("replay_about")} on={capture.replay} onChange={capture.onReplay} />}
      </Part>

      {status?.fan && (
        <Part title={t("cool_title")}>
          <Choice<string> name={t("cool_title")} value={fan.busy ? "" : status.fan.choice} of={FANS.map((f) => [f, t(`panel_fan_${f}`)])} onChange={(to) => !fan.busy && void keep(to as FanChoice)} />
          <ActionError text={fan.error} />
        </Part>
      )}

      {starter.can && (
        <Part title={t("panel_other")}>
          {(cards.length > 6 || words) && (
            <label className="relative block">
              <Search size={14} aria-hidden className="absolute start-3 top-1/2 -translate-y-1/2 text-white/60" />
              <input type="search" value={words} onChange={(e) => setWords(e.target.value)} aria-label={t("games_search")} placeholder={t("games_search")} className="min-h-9 w-full rounded-full bg-white/10 ps-8 pe-3 text-xs outline-none placeholder:text-white/50 focus-visible:ring-2 focus-visible:ring-white/60" />
            </label>
          )}
          {!items ? (
            <p className="flex items-center gap-2 text-xs text-white/60">
              <Spinner /> {t("games_reading")}
            </p>
          ) : others.length === 0 ? (
            <p className="text-xs text-white/60">{t(words ? "games_not_found" : "panel_none")}</p>
          ) : (
            <ul className="space-y-1">
              {others.map((g) => (
                <li key={g.path}>
                  <button
                    type="button"
                    disabled={!!starter.starting}
                    aria-label={`${t("start_here")}: ${g.title}`}
                    onClick={() => starter.startHere(g)}
                    className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-xl p-2 text-start hover:bg-white/10 disabled:opacity-60"
                  >
                    <Picture key={g.picture} src={g.picture} or={g.orPicture} disc={g.group === "disc"} />
                    <span className="min-w-0 flex-1 text-xs font-medium">
                      <span className="line-clamp-2">{g.title}</span>
                    </span>
                    {starter.starting === g.path ? <Spinner /> : <Play size={15} fill="currentColor" aria-hidden className="shrink-0" />}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Part>
      )}
    </>
  );
}

const startable = (g: Item) => g.group !== "data" && !g.encrypted && g.system !== "dvd" && g.system !== "bd";

const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-2.5">
    <h3 className="text-xs font-semibold text-white/60">{title}</h3>
    {children}
  </section>
);
