import {
  ArrowRight,
  Boxes,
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
  Usb,
  WifiOff,
} from "lucide-react";
import type { Console } from "../api";
import { size } from "../format";
import { href, type Screen } from "../nav";
import type { Live } from "../status";
import { t } from "../strings";
import { Badge, Metric } from "../ui";

const HEADING = "mb-1 text-[0.6875rem] font-medium uppercase tracking-[0.08em] text-(--muted)";

function greeting() {
  const hour = new Date().getHours();
  return t(hour < 12 ? "hello_morning" : hour < 18 ? "hello_afternoon" : "hello_evening");
}

export function Home({
  console,
  live,
  engineUp,
  openDrive,
}: {
  console: Console;
  live: Live;
  engineUp: boolean;
  openDrive: (path: string) => void;
}) {
  const { status, problem } = live;
  const up = !!status && !problem;
  const off = problem ? t("offline_short") : status ? null : t("checking");
  // What webMAN alone cannot do.
  const needsHelper = off ?? (status?.helper ? null : t("needs_helper"));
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
          <section className="card waves relative overflow-hidden p-6 text-white">
            <div className="relative z-10 flex items-start gap-4">
              <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-white/15">
                <MonitorPlay size={22} aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 className="text-lg font-semibold tracking-[-0.01em]">{t("nav_play")}</h2>
                <p className="mt-0.5 max-w-xl text-white/80">{t("home_play_body", { name: console.name })}</p>
              </div>
            </div>
            <a
              href={href("play")}
              className="relative z-10 mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-6 text-sm font-semibold text-[#0d2f66] hover:bg-white/90"
            >
              <PlayIcon size={16} aria-hidden fill="currentColor" />
              {t("nav_play")}
            </a>
          </section>

          <section
            aria-label={t("home_actions")}
            className="grid grid-cols-2 gap-3 lg:grid-cols-3"
          >
            <Tile to="send" icon={PackagePlus} label={t("nav_install")} blocked={off} />
            <Tile to="games" icon={Gamepad2} label={t("nav_games")} blocked={off} />
            <Tile to="files" icon={FolderTree} label={t("nav_files")} blocked={off} />
            <Tile to="saves" icon={Save} label={t("nav_saves")} blocked={off} />
            <Tile to="console" icon={Cpu} label={t("nav_console")} blocked={off} />
            <Tile to="payloads" icon={Boxes} label={t("nav_payloads")} blocked={needsHelper} />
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
            value={up && status.webman ? (status.game ?? t("home_menu")) : null}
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
                    <span className="flex-1 font-medium">{v.path.slice(1)}</span>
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
function Tile(p: { to: Screen; icon: LucideIcon; label: string; blocked: string | null }) {
  const inside = (
    <span className="flex h-full flex-col items-start justify-between gap-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-(--color-accent-soft) text-(--accent)">
        <p.icon size={18} aria-hidden />
      </span>
      <span className="min-w-0 max-w-full">
        <span className="flex items-center gap-1 text-[0.9375rem] leading-tight font-medium tracking-[-0.01em]">
          {p.label}
          {!p.blocked && <ChevronRight size={15} aria-hidden className="shrink-0 text-(--muted) rtl:rotate-180" />}
        </span>
        <span className="mt-0.5 block truncate text-[0.6875rem] text-(--muted)">
          {p.blocked ?? t("ready")}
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
