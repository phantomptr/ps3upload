import {
  ArrowRight,
  Gamepad2,
  Cable,
  ChevronRight,
  Cpu,
  FolderTree,
  HardDrive,
  type LucideIcon,
  MonitorPlay,
  PackagePlus,
  Play as PlayIcon,
  RefreshCw,
  Save,
  Square,
  Usb,
  WifiOff,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Console, type Played } from "../api";
import { size } from "../format";
import { go, href, type Screen } from "../nav";
import { type Item, knownItems, libraryCards, sameGame, useItems } from "../library";
import { driveName } from "../places";
import type { Starter } from "../starter";
import type { Live } from "../status";
import { t } from "../strings";
import { Badge, Button, Metric, Skeletons, Spinner } from "../ui";
import { runs } from "./GamePage";
import { Picture } from "./Games";

const HEADING = "mb-1 text-[0.6875rem] font-medium uppercase tracking-[0.08em] text-(--muted)";

function greeting() {
  const hour = new Date().getHours();
  return t(hour < 12 ? "hello_morning" : hour < 18 ? "hello_afternoon" : "hello_evening");
}

export function Home({
  console,
  live,
  starter,
  engineUp,
  openDrive,
}: {
  console: Console;
  live: Live;
  starter: Starter;
  engineUp: boolean;
  openDrive: (path: string) => void;
}) {
  const { status, problem } = live;
  const up = !!status && !problem;
  const off = problem ? t("offline_short") : status ? null : t("checking");
  const cards = libraryCards(knownItems(console.id)).filter((g) => g.group !== "data" && g.id !== OURS);
  const internal = up ? status.volumes.find((v) => v.path === "/dev_hdd0") : undefined;
  const warm = Math.max(status?.sensors.cpu_c ?? 0, status?.sensors.rsx_c ?? 0);
  return (
    <div className="app-page">
      <header className="mb-7 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="mb-1 font-medium text-(--muted)">{greeting()}</p>
          <h1 className="text-[2.25rem] leading-[1.05] font-bold tracking-[-0.035em] sm:text-[3rem]">
            {t("nav_home")}
          </h1>
          <p className="mt-2 max-w-2xl text-(--muted)">{t("home_intro")}</p>
        </div>
        <div className="shrink-0">
          {up && <Badge tone="good">{t("connected")}</Badge>}
          {problem && <Badge tone="bad">{t("offline")}</Badge>}
        </div>
      </header>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 space-y-6">
          {up && status.running?.state === "game" && <Now console={console.id} live={live} starter={starter} />}
          <section className="card p-5">
            <div className="flex items-center gap-4">
              <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-(--color-accent-soft) text-(--accent)">
                <MonitorPlay size={22} aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 className="text-lg font-semibold tracking-[-0.01em]">{t("nav_play")}</h2>
                <p className="mt-0.5 text-sm text-(--muted)">{t("home_play_body", { name: console.name })}</p>
              </div>
            </div>
            <a
              href={href("play")}
              className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-full bg-(--color-accent-solid) px-5 text-sm font-medium text-white hover:brightness-110"
            >
              <PlayIcon size={16} aria-hidden fill="currentColor" />
              {t("nav_play")}
            </a>
          </section>

          {up && status.helper && <Shelf console={console.id} live={live} starter={starter} />}

          <section
            aria-label={t("home_actions")}
            className="grid grid-cols-2 gap-3 lg:grid-cols-3"
          >
            <Tile to="send" icon={PackagePlus} label={t("nav_install")} blocked={off} says={t("tile_send")} />
            <Tile to="games" icon={Gamepad2} label={t("nav_games")} blocked={off} says={cards.length ? t("tile_games", { count: cards.length }) : undefined} />
            <Tile to="files" icon={FolderTree} label={t("nav_files")} blocked={off} says={up && status.volumes.length ? status.volumes.map((v) => driveName(v.path)).join(", ") : undefined} />
            <Tile to="saves" icon={Save} label={t("nav_saves")} blocked={off} says={t("tile_saves")} />
            <Tile to="console" icon={Cpu} label={t("nav_console")} blocked={off} says={warm ? t("cool_now", { degrees: warm, fan: status?.sensors.fan_percent ?? "–" }) : undefined} />
            <Tile to="storage" icon={HardDrive} label={t("nav_storage")} blocked={off} says={internal && t("free", { size: size(internal.free) })} />
          </section>
        </div>

        <aside className="card min-w-0 self-start p-5">
          <div className="flex items-start gap-3">
            <span
              className={`grid size-10 shrink-0 place-items-center rounded-full ${
                problem
                  ? "bg-(--color-warn-soft) text-(--warn)"
                  : up
                    ? "bg-(--color-accent-soft) text-(--accent)"
                    : "bg-(--color-surface-3) text-(--muted)"
              }`}
            >
              {problem ? <WifiOff size={18} aria-hidden /> : <Cable size={18} aria-hidden />}
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-2 font-semibold">
                <span className="min-w-0 flex-1 truncate">
                  {problem ? t("offline") : up ? t("ready_title") : console.name}
                </span>
                <button
                  type="button"
                  aria-label={t("retry")}
                  title={t("retry")}
                  onClick={() => void live.refresh()}
                  className="shrink-0 rounded-full p-1 text-(--muted) hover:bg-(--color-surface-3) hover:text-(--text)"
                >
                  <RefreshCw size={14} aria-hidden />
                </button>
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed break-words text-(--muted)">
                {problem
                  ? `${problem.replace(/\.$/, "")}. ${t("offline_body")}`
                  : up
                    ? t(status.helper ? "ready_body" : "ready_webman")
                    : t("checking")}
              </p>
            </div>
          </div>

          <a
            href={href("connection")}
            className="card mt-4 flex min-h-11 items-center justify-between rounded-full! px-5 font-medium hover:bg-(--float)"
          >
            {t("home_manage")}
            <ArrowRight size={16} aria-hidden className="text-(--muted) rtl:rotate-180" />
          </a>

          <h3 className={`${HEADING} mt-5`}>{t("home_status")}</h3>
          <Metric label={t("address")} value={console.host} />
          <Metric
            label={t("status_engine")}
            value={t(engineUp ? "engine_up" : "engine_down")}
            tone={engineUp ? "good" : "bad"}
          />
          <Metric label={t("helper")} value={up && status.helper ? `v${status.helper}` : null} tone="good" />
          <Metric label="webMAN" value={up ? status.webman : null} />
          <Metric label={t("firmware")} value={up ? status.firmware : null} />
          <Metric
            label={t("running")}
            value={!up ? null : status.running ? (status.running.state === "menu" ? t("home_menu") : (status.running.title ?? t("now_unknown"))) : status.webman ? (status.game ?? t("home_menu")) : null}
          />

          {up && (
            <>
              <div className="mt-5 rounded-(--radius-card) border border-(--glass-edge) bg-(--color-surface) p-4">
                <h3 className="text-xs font-semibold">{t("temperatures")}</h3>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <Sensor label="CPU" value={status.sensors.cpu_c} unit="°C" hot={80} />
                  <Sensor label="GPU" value={status.sensors.rsx_c} unit="°C" hot={80} />
                  <Sensor label={t("fan")} value={status.sensors.fan_percent} unit="%" />
                </div>
              </div>
              <h3 className={`${HEADING} mt-5`}>{t("storage")}</h3>
              {status.volumes.map((v) => {
                const Icon = v.path.startsWith("/dev_usb") ? Usb : HardDrive;
                return (
                  <button
                    key={v.path}
                    type="button"
                    onClick={() => openDrive(v.path)}
                    className="-mx-2 flex min-h-9 w-[calc(100%+1rem)] items-center gap-2.5 rounded-(--radius-field) px-2 text-start hover:bg-(--hover)"
                  >
                    <Icon size={16} aria-hidden className="shrink-0 text-(--muted)" />
                    <span className="flex-1 font-medium">{driveName(v.path)}</span>
                    <span className="text-(--muted)">{t("free", { size: size(v.free) })}</span>
                  </button>
                );
              })}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

/** Our own app in the PS3's menu: nobody plays that. */
const OURS = "PSUP00001";

/** The newest games, ready to start. */
function Shelf({ console, live, starter }: { console: string; live: Live; starter: Starter }) {
  const { items } = useItems(console);
  const [played, setPlayed] = useState<Played[]>([]);
  useEffect(() => void api.played(console).then((all) => Array.isArray(all) && setPlayed(all), () => undefined), [console]);
  /** What was played last comes first, then the newest. */
  const last = (g: Item) => played.find((p) => sameGame(p.id, g.id))?.last ?? 0;
  const games = libraryCards(items ?? [])
    .filter((g) => (g.group === "game" || g.group === "disc") && g.id !== OURS)
    .toSorted((a, b) => last(b) - last(a) || b.modified.localeCompare(a.modified))
    .slice(0, 4);
  if (items && !games.length) return null;
  return (
    <section aria-label={t("shelf_title")}>
      <div className="mb-2.5 flex items-center justify-between gap-3 px-1">
        <h2 className="font-semibold">{t("shelf_title")}</h2>
        <a href={href("games")} className="inline-flex min-h-8 items-center gap-1 text-sm text-(--accent) hover:underline">
          {t("shelf_all")}
          <ChevronRight size={15} aria-hidden className="rtl:rotate-180" />
        </a>
      </div>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {!items && <Skeletons count={4} className="aspect-[320/200]" />}
        {games.map((g) => {
          const can = starter.can && !g.encrypted && g.system !== "dvd" && g.system !== "bd" && !runs(g, live.status);
          return (
            <li key={g.path} className="group min-w-0">
              <div className="cover">
                <div>
                  <a href={`${href("games")}?${new URLSearchParams({ game: g.path })}`} aria-label={g.title} className="absolute inset-0 grid place-items-center">
                    <Picture key={g.picture} cover src={g.picture} or={g.orPicture} disc={g.group === "disc"} />
                  </a>
                  {can && (
                    <button type="button" aria-label={`${t("start")}: ${g.title}`} title={t("start")} disabled={!!starter.starting} onClick={() => starter.choose(g)} className="cover-start">
                      {starter.starting === g.path ? <Spinner /> : <PlayIcon size={17} fill="currentColor" aria-hidden />}
                    </button>
                  )}
                </div>
              </div>
              <p className="truncate px-1 pt-2 text-sm font-medium" title={g.title}>
                {g.title}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What runs on the PS3, and the way to end it. */
function Now({ console, live, starter }: { console: string; live: Live; starter: Starter }) {
  const running = live.status!.running!;
  const item = libraryCards(knownItems(console)).find((i) => i.group !== "data" && (sameGame(i.id, running.id) || (!running.id && i.title === running.title)));
  return (
    <section className="card flex flex-wrap items-center gap-4 p-4" aria-label={t("now_title")}>
      <div className="grid aspect-[320/176] w-32 shrink-0 place-items-center overflow-hidden rounded-xl bg-(--color-surface-3)">
        {item ? <Picture key={item.picture} cover src={item.picture} or={item.orPicture} disc={item.group === "disc"} /> : <Gamepad2 size={28} aria-hidden className="text-(--muted)" />}
      </div>
      <div className="min-w-40 flex-1">
        <p className="flex items-center gap-2 text-xs font-medium text-(--good)">
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          {t("now_title")}
        </p>
        <p className="mt-0.5 line-clamp-2 text-base font-semibold">{running.title ?? item?.title ?? t("now_unknown")}</p>
        {running.id && <p className="text-xs text-(--muted)">{running.id}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {item && <Button onClick={() => go("games", { game: item.path })}>{t("game_about")}</Button>}
        <Button look="danger" busy={starter.closing} icon={<Square size={14} fill="currentColor" />} onClick={starter.close}>
          {t("game_close")}
        </Button>
      </div>
    </section>
  );
}

function Sensor(p: { label: string; value: number | null; unit: string; hot?: number }) {
  const hot = p.hot !== undefined && p.value !== null && p.value >= p.hot;
  return (
    <div className="rounded-2xl bg-(--card) px-2.5 py-2">
      <div className="truncate text-[0.625rem] tracking-wide text-(--muted) uppercase">{p.label}</div>
      <div className={`mt-0.5 text-base font-semibold ${hot ? "text-(--bad)" : ""}`}>
        <bdi>{p.value === null ? "–" : `${p.value} ${p.unit}`}</bdi>
      </div>
    </div>
  );
}

/** An action as an even tile: "Ready", or why it is off, in words. */
function Tile(p: { to: Screen; icon: LucideIcon; label: string; blocked: string | null; says?: string }) {
  const inside = (
    <span className="flex h-full flex-col items-start justify-between gap-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-(--color-accent-soft) text-(--accent)">
        <p.icon size={18} aria-hidden />
      </span>
      <span className="min-w-0 max-w-full">
        <span className="flex items-center gap-1 text-[0.9375rem] leading-tight font-medium tracking-[-0.01em]">
          <span className="min-w-0 [overflow-wrap:anywhere] hyphens-auto">{p.label}</span>
          {!p.blocked && <ChevronRight size={15} aria-hidden className="shrink-0 text-(--muted) rtl:rotate-180" />}
        </span>
        <span className="mt-0.5 block truncate text-[0.6875rem] text-(--muted)">
          {p.blocked ?? p.says ?? t("ready")}
        </span>
      </span>
    </span>
  );
  return p.blocked ? (
    <div aria-disabled className="action-tile">
      {inside}
    </div>
  ) : (
    <a href={href(p.to)} className="action-tile">
      {inside}
    </a>
  );
}
