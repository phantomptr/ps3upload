import {
  Cable,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Moon,
  Plus,
  RotateCw,
  Sun,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Console } from "../api";
import { FIXED, go, href, PHONE, type Screen, SCREENS, SECTIONS } from "../nav";
import type { Live } from "../status";
import { t } from "../strings";
import { Dot, Spinner } from "../ui";

export interface ShellProps {
  screen: Screen;
  version: string | null;
  newer: string | null;
  engineUp: boolean;
  consoles: Console[];
  console: Console | undefined;
  live: Live;
  active: number;
  dark: boolean;
  onChoose: (id: string) => void;
  onAdd: () => void;
  onTheme: () => void;
  children: ReactNode;
}

/** The window as in PS4Upload and PS5Upload: the sidebar, the row of consoles over the screen, the status
 *  line under it. On a phone a bar on top and a floating one at the bottom. */
export function Shell(p: ShellProps) {
  return (
    <div className="flex h-full flex-col">
      <PhoneTop {...p} />
      <div className="flex min-h-0 flex-1">
        <Sidebar {...p} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopRow {...p} />
          <main key={p.screen} className="min-h-0 flex-1 overflow-y-auto">
            {p.children}
          </main>
        </div>
      </div>
      <StatusLine {...p} />
      <PhoneNav {...p} />
    </div>
  );
}

function NavLink({ screen, open, dot }: { screen: Screen; open: Screen; dot?: ReactNode }) {
  const { label, icon: Icon } = SCREENS[screen];
  return (
    <a
      href={href(screen)}
      aria-current={open === screen ? "page" : undefined}
      className="nav-pill flex h-9 items-center gap-3 rounded-(--radius-field) px-4 text-[0.875rem]"
    >
      <Icon size={19} strokeWidth={1.7} className="nav-pill-icon shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{t(label)}</span>
      {dot}
    </a>
  );
}

const SECTION =
  "px-2 pb-2 text-[0.6875rem] font-medium uppercase tracking-[0.08em] text-(--muted)";

function Sidebar({ screen, version, newer, consoles, console, live, active, onChoose, onAdd }: ShellProps) {
  return (
    <aside className="shell-sidebar hidden min-h-0 w-[17rem] shrink-0 flex-col md:flex">
      <a href={href("help")} className="flex h-[5.5rem] shrink-0 items-center gap-3 ps-6 pe-3">
        <img src="/icon.svg" alt="" className="size-[38px] shrink-0" />
        <span className="min-w-0">
          <span className="block truncate text-[1.25rem] leading-tight font-semibold tracking-[-0.02em]">
            PS3Upload
          </span>
          {version && (
            <span className="block text-[0.6875rem] font-medium text-(--muted)">v{version}</span>
          )}
        </span>
      </a>
      <Switcher {...{ consoles, console, live, onChoose, onAdd }} />
      <nav aria-label={t("nav_label")} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        <div className="space-y-1">
          {FIXED.map((s) => (
            <NavLink key={s} screen={s} open={screen} />
          ))}
        </div>
        {SECTIONS.map(({ title, screens }) => (
          <section key={title} className="mt-5">
            <h2 className={SECTION}>{t(title)}</h2>
            <div className="space-y-1">
              {screens.map((s) => (
                <NavLink
                  key={s}
                  screen={s}
                  open={screen}
                  dot={
                    s === "activity" && active > 0 ? (
                      <span className="rounded-full bg-(--color-accent-solid) px-2 text-xs leading-5 text-white">
                        {active}
                      </span>
                    ) : s === "help" && newer ? (
                      <span
                        role="img"
                        aria-label={t("update_found", { version: newer })}
                        className="size-2 rounded-full bg-(--color-accent)"
                      />
                    ) : null
                  }
                />
              ))}
            </div>
          </section>
        ))}
      </nav>
    </aside>
  );
}

/** The PS3 on show; opens a list to switch or add one. */
function Switcher({
  consoles,
  console,
  live,
  onChoose,
  onAdd,
}: Pick<ShellProps, "consoles" | "console" | "live" | "onChoose" | "onAdd">) {
  const [open, setOpen] = useState(false);
  const item = "flex w-full items-center gap-2 px-4 py-2 text-start text-xs hover:bg-(--color-surface-3)";
  return (
    <div
      className="relative mx-4 mb-1"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => (console ? setOpen(!open) : onAdd())}
        className="card flex min-h-12 w-full items-center gap-2.5 rounded-full! py-1.5 ps-1.5 pe-4 text-start text-xs hover:bg-(--float)"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-(--color-accent-soft) text-(--accent)">
          <Cable size={15} aria-hidden />
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          {console ? (
            <>
              <span className="block truncate font-medium">{console.name}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-(--muted)">
                <Dot light={live.light} />
                <span className="truncate">{console.host}</span>
              </span>
            </>
          ) : (
            <span className="text-(--muted)">{t("console_none")}</span>
          )}
        </span>
        {console && <ChevronDown size={12} aria-hidden className="shrink-0 text-(--muted)" />}
      </button>
      {open && (
        <div className="glass-float absolute inset-x-0 top-[calc(100%+0.35rem)] z-40 rounded-(--radius-card) py-1.5">
          {consoles.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === console?.id}
              className={`${item} aria-pressed:bg-(--color-surface-3)`}
              onClick={() => {
                onChoose(c.id);
                setOpen(false);
              }}
            >
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              <span className="text-(--muted)">{c.host}</span>
            </button>
          ))}
          <button
            type="button"
            className={item}
            onClick={() => {
              setOpen(false);
              onAdd();
            }}
          >
            <Plus size={12} aria-hidden />
            {t("add_ps3")}
          </button>
        </div>
      )}
    </div>
  );
}

/** One pill for each PS3. */
function ConsoleTabs({ consoles, console, live, onChoose, onAdd }: ShellProps) {
  return (
    <div className="flex min-w-0 items-center gap-2 overflow-x-auto p-1">
      {consoles.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={c.id === console?.id}
          onClick={() => onChoose(c.id)}
          className="flex h-9 max-w-52 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-medium hover:bg-(--hover) aria-pressed:bg-(--pill) aria-pressed:font-semibold"
        >
          {c.id === console?.id && <Dot light={live.light} />}
          <span className="truncate">{c.name}</span>
        </button>
      ))}
      <button
        type="button"
        onClick={onAdd}
        aria-label={t("add_ps3")}
        title={t("add_ps3")}
        className="grid size-9 shrink-0 place-items-center rounded-full border border-dashed border-(--color-border-strong) text-(--muted) hover:bg-(--hover) hover:text-(--text)"
      >
        <Plus size={16} aria-hidden />
      </button>
    </div>
  );
}

function Orb({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} className="icon-orb-button" onClick={onClick}>
      {children}
    </button>
  );
}

const Reload = () => (
  <Orb label={t("reload")} onClick={() => location.reload()}>
    <RotateCw size={18} aria-hidden />
  </Orb>
);

function TopRow(p: ShellProps) {
  const step = "grid size-9 place-items-center rounded-full text-(--muted) hover:bg-(--hover) hover:text-(--text)";
  return (
    <div className="hidden min-w-0 items-center gap-3 px-6 pt-4 md:flex">
      <div className="card flex shrink-0 rounded-full! p-1">
        <button type="button" aria-label={t("back")} title={t("back")} className={step} onClick={() => history.back()}>
          <ChevronLeft size={17} aria-hidden />
        </button>
        <button type="button" aria-label={t("forward")} title={t("forward")} className={step} onClick={() => history.forward()}>
          <ChevronRight size={17} aria-hidden />
        </button>
      </div>
      <div className="min-w-0 flex-1">
        <ConsoleTabs {...p} />
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <Reload />
        <Orb label={t(p.dark ? "theme_to_light" : "theme_to_dark")} onClick={p.onTheme}>
          {p.dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
        </Orb>
      </div>
    </div>
  );
}

function PhoneTop(p: ShellProps) {
  return (
    <div className="shrink-0 px-3 pt-[calc(env(safe-area-inset-top)+0.5rem)] md:hidden">
      <div className="flex items-center gap-2.5">
        <img src="/icon.svg" alt="" className="size-7 shrink-0" />
        <span className="flex-1 text-base font-semibold tracking-[-0.02em]">PS3Upload</span>
        <Reload />
      </div>
      <ConsoleTabs {...p} />
    </div>
  );
}

function PhoneNav({ screen, active }: ShellProps) {
  // A screen that is not in the bar is one of More's.
  const lit = PHONE.includes(screen) ? screen : "more";
  return (
    <nav
      aria-label={t("nav_label")}
      className="glass-float fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.6rem)] z-40 flex h-16 items-stretch gap-0.5 rounded-full p-1.5 md:hidden"
    >
      {PHONE.map((s) => {
        const { label, icon: Icon } = SCREENS[s];
        return (
          <a
            key={s}
            href={href(s)}
            aria-current={lit === s ? "page" : undefined}
            className="nav-pill flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full text-[0.6875rem] font-medium"
          >
            <span className="relative">
              <Icon size={21} strokeWidth={1.8} className="nav-pill-icon" aria-hidden />
              {s === "more" && active > 0 && (
                <span className="absolute -end-1 -top-0.5 size-2 rounded-full bg-(--color-accent)" />
              )}
            </span>
            <span className="max-w-full truncate tracking-tight">
              {t(s === "send" ? "nav_install_short" : label)}
            </span>
          </a>
        );
      })}
    </nav>
  );
}

function StatusLine({ engineUp, console, live, active }: ShellProps) {
  return (
    <div className="hidden min-h-9 items-center gap-3 px-8 pt-1.5 pb-[0.35rem] text-[0.6875rem] whitespace-nowrap text-(--muted) md:flex">
      <span className="flex items-center gap-2">
        <Dot light={engineUp ? "good" : "bad"} />
        {t("status_engine")}
      </span>
      <span className="h-3 w-px bg-(--line)" aria-hidden />
      <span className="flex items-center gap-2">
        <Dot light={console ? live.light : "idle"} />
        {console?.name ?? t("console_none")}
        {live.status?.helper && !live.problem && (
          <span className="rounded-full border border-(--color-border-strong) px-2 font-mono text-[0.625rem]">
            {t("status_helper", { version: live.status.helper })}
          </span>
        )}
      </span>
      <button
        type="button"
        onClick={() => go("activity")}
        className="ms-auto flex items-center gap-1.5 rounded-full px-2 py-0.5 hover:bg-(--color-surface-3) hover:text-(--text)"
      >
        {active > 0 && <Spinner />}
        {active > 0 ? t("status_running", { count: active }) : t("status_nothing")}
        <ChevronUp size={12} aria-hidden />
      </button>
    </div>
  );
}
