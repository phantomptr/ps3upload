import {
  Cable,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RotateCw,
  Search,
  Sun,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Console, Transfer } from "../api";
import { baseName, duration, size } from "../format";
import { FIXED, go, href, PHONE, type Screen, SCREENS, SECTIONS } from "../nav";
import type { Live } from "../status";
import { t } from "../strings";
import { Dot, Spinner } from "../ui";
import { isMac, Palette } from "./Palette";
import { Inbox } from "./Toasts";

export interface ShellProps {
  screen: Screen;
  version: string | null;
  newer: string | null;
  engineUp: boolean;
  consoles: Console[];
  console: Console | undefined;
  live: Live;
  active: number;
  /** The transfer that runs. */
  running: Transfer | undefined;
  dark: boolean;
  onChoose: (id: string) => void;
  onAdd: () => void;
  onTheme: () => void;
  children: ReactNode;
}

/** The window as in PS4Upload and PS5Upload: the sidebar, the row of consoles over the screen, the status
 *  line under it. On a phone a bar on top and a floating one at the bottom. */
export function Shell(p: ShellProps) {
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // By its place on a keyboard that has no "k", like a Russian one.
      const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() === "k" : e.code === "KeyK";
      if (!k || !(isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      e.preventDefault();
      // Not over another window, which would stay behind it.
      setSearching((on) => !on && !document.querySelector("dialog[open]"));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const search = () => setSearching(true);
  return (
    // Nothing beside the camera of a phone on its side, nor under a tablet's status bar. PhoneTop keeps its own distance.
    <div className="flex h-full flex-col ps-[env(safe-area-inset-left)] pe-[env(safe-area-inset-right)] md:pt-(--safe-top) md:pb-[env(safe-area-inset-bottom)]">
      <PhoneTop {...p} onSearch={search} />
      <div className="relative flex min-h-0 flex-1">
        <Sidebar {...p} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopRow {...p} onSearch={search} />
          <main key={p.screen} className="min-h-0 flex-1 overflow-y-auto">
            <div className="anim-screen">{p.children}</div>
          </main>
        </div>
      </div>
      <StatusLine {...p} />
      <PhoneNav {...p} />
      {searching && <Palette {...p} onClose={() => setSearching(false)} />}
    </div>
  );
}

function NavLink({
  screen,
  open,
  dot,
  narrow,
}: {
  screen: Screen;
  open: Screen;
  dot?: ReactNode;
  /** Only the icon. */
  narrow: boolean;
}) {
  const { label, icon: Icon } = SCREENS[screen];
  return (
    <a
      href={href(screen)}
      aria-current={open === screen ? "page" : undefined}
      title={t(label)}
      className={`nav-pill relative flex h-9 items-center rounded-(--radius-field) text-[0.875rem] ${narrow ? "justify-center" : "gap-3 px-4"}`}
    >
      <Icon size={19} strokeWidth={1.7} className="nav-pill-icon shrink-0" aria-hidden />
      <span className={narrow ? "sr-only" : "min-w-0 flex-1 truncate"}>{t(label)}</span>
      {dot && (narrow ? <span className="absolute end-1 top-1 size-2 rounded-full bg-(--color-accent)" /> : dot)}
    </a>
  );
}

const SECTION =
  "px-2 pb-2 text-[0.6875rem] font-medium uppercase tracking-[0.08em] text-(--muted)";

const NARROW = "ps3upload.sidebar";

function useQuery(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const changed = () => setMatches(list.matches);
    list.addEventListener("change", changed);
    return () => list.removeEventListener("change", changed);
  }, [query]);
  return matches;
}

function Sidebar({ screen, version, newer, consoles, console, live, active, onChoose, onAdd }: ShellProps) {
  const [folded, setNarrow] = useState(() => localStorage.getItem(NARROW) === "1");
  // A phone on its side: too little room for the words of the sidebar.
  const short = useQuery("(max-height: 499px)");
  // A tablet held upright: with all of it beside a screen, that one had no room. It opens over the screen there.
  const tight = useQuery("(max-width: 1023px)");
  const [over, setOver] = useState(false);
  useEffect(() => setOver(false), [screen, tight]);
  const narrow = short || (tight ? !over : folded);
  const floats = tight && !narrow;
  useEffect(() => {
    if (!floats) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOver(false);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [floats]);
  const fold = () => {
    if (tight) return setOver(!over);
    localStorage.setItem(NARROW, narrow ? "0" : "1");
    setNarrow(!narrow);
  };
  const Fold = narrow ? PanelLeftOpen : PanelLeftClose;
  const folder = (
    <button
      type="button"
      onClick={fold}
      aria-label={t(narrow ? "sidebar_open" : "sidebar_fold")}
      title={t(narrow ? "sidebar_open" : "sidebar_fold")}
      className="grid size-9 shrink-0 place-items-center rounded-full text-(--muted) hover:bg-(--hover) hover:text-(--text)"
    >
      <Fold size={17} aria-hidden />
    </button>
  );
  return (
    <>
      {floats && (
        <>
          <div className="hidden w-[4.75rem] shrink-0 md:block" />
          <div aria-hidden className="absolute inset-0 z-40 hidden bg-black/40 md:block" onClick={() => setOver(false)} />
        </>
      )}
      <aside
        className={`shell-sidebar hidden min-h-0 shrink-0 flex-col transition-[width] duration-200 md:flex ${narrow ? "w-[4.75rem]" : "w-[17rem]"} ${floats ? "absolute inset-y-0 start-0 z-50 shadow-2xl" : ""}`}
        // The page must not show through.
        style={floats ? { background: "var(--bg)" } : undefined}
      >
        <div className={`flex shrink-0 items-center ${narrow ? "flex-col gap-2 pt-5 pb-2" : "h-[5.5rem] gap-1 ps-6 pe-3"}`}>
          <a href={href("help")} className="flex min-w-0 flex-1 items-center gap-3">
            <img src="/icon.svg" alt={narrow ? "PS3Upload" : ""} className="size-[38px] shrink-0" />
            {!narrow && (
              <span className="min-w-0">
                <span className="block truncate text-[1.25rem] leading-tight font-semibold tracking-[-0.02em]">
                  PS3Upload
                </span>
                {version && (
                  <span className="block text-[0.6875rem] font-medium text-(--muted)">v{version}</span>
                )}
              </span>
            )}
          </a>
          {!short && folder}
        </div>
        {!narrow && <Switcher {...{ consoles, console, live, onChoose, onAdd }} />}
        <nav aria-label={t("nav_label")} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <div className="space-y-1">
            {FIXED.map((s) => (
              <NavLink key={s} screen={s} open={screen} narrow={narrow} />
            ))}
          </div>
          {SECTIONS.map(({ title, screens }) => (
            <section key={title} className="mt-5">
              {narrow ? <hr className="mx-2 mb-3 border-(--line)" /> : <h2 className={SECTION}>{t(title)}</h2>}
              <div className="space-y-1">
                {screens.map((s) => (
                  <NavLink
                    key={s}
                    screen={s}
                    open={screen}
                    narrow={narrow}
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
    </>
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
  const box = useRef<HTMLDivElement>(null);
  // Safari gives a pressed button no focus, so nothing is lost when one clicks elsewhere.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  const item = "flex w-full items-center gap-2 px-4 py-2 text-start text-xs hover:bg-(--color-surface-3)";
  return (
    <div
      ref={box}
      className="relative mx-4 mb-1"
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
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

function TopRow(p: ShellProps & { onSearch: () => void }) {
  const step = "grid size-9 place-items-center rounded-full text-(--muted) hover:bg-(--hover) hover:text-(--text)";
  return (
    <div className="hidden min-w-0 items-center gap-3 px-6 pt-4 md:flex">
      <div className="card flex shrink-0 rounded-full! p-1">
        <button type="button" aria-label={t("back")} title={t("back")} className={step} onClick={() => history.back()}>
          <ChevronLeft size={17} aria-hidden className="rtl:rotate-180" />
        </button>
        <button type="button" aria-label={t("forward")} title={t("forward")} className={step} onClick={() => history.forward()}>
          <ChevronRight size={17} aria-hidden className="rtl:rotate-180" />
        </button>
      </div>
      {/* One PS3 is in the sidebar already. */}
      <div className="min-w-0 flex-1">{p.consoles.length > 1 && <ConsoleTabs {...p} />}</div>
      <div className="flex shrink-0 items-center gap-2.5">
        <button
          type="button"
          onClick={p.onSearch}
          aria-label={t("search")}
          className="card flex h-11 items-center gap-2.5 rounded-full! px-4 text-(--muted) hover:bg-(--float) hover:text-(--text) lg:w-60"
        >
          <Search size={17} aria-hidden />
          <span className="hidden flex-1 text-start lg:block">{t("search")}</span>
          <kbd dir="ltr" className="hidden rounded-full border border-(--color-border-strong) px-2 font-mono text-[0.6875rem] lg:block">
            {isMac ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
        <Reload />
        <Inbox />
        <Orb label={t(p.dark ? "theme_to_light" : "theme_to_dark")} onClick={p.onTheme}>
          {p.dark ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
        </Orb>
      </div>
    </div>
  );
}

function PhoneTop(p: ShellProps & { onSearch: () => void }) {
  return (
    <div className="relative z-30 shrink-0 px-3 pt-[calc(env(safe-area-inset-top)+0.5rem)] md:hidden">
      <div className="flex items-center gap-1">
        <img src="/icon.svg" alt="" className="size-7 shrink-0" />
        <span className="ms-1.5 flex-1 text-base font-semibold tracking-[-0.02em]">PS3Upload</span>
        <button
          type="button"
          onClick={p.onSearch}
          aria-label={t("search")}
          className="grid size-10 place-items-center rounded-full text-(--muted)"
        >
          <Search size={18} aria-hidden />
        </button>
        <Inbox small />
        <button
          type="button"
          onClick={() => location.reload()}
          aria-label={t("reload")}
          className="grid size-10 place-items-center rounded-full text-(--muted)"
        >
          <RotateCw size={17} aria-hidden />
        </button>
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
            <span className="max-w-full truncate tracking-tight max-[380px]:text-[0.625rem]">
              {t(s === "send" ? "nav_install_short" : label)}
            </span>
          </a>
        );
      })}
    </nav>
  );
}

function StatusLine({ engineUp, console, live, active, running }: ShellProps) {
  const part = running?.bytes_total ? running.bytes_done / running.bytes_total : 0;
  const left = running?.bytes_per_second
    ? (running.bytes_total - running.bytes_done) / running.bytes_per_second
    : 0;
  const facts = running && [
    running.bytes_total > 0 && `${Math.floor(part * 100)}%`,
    running.bytes_per_second && `${size(running.bytes_per_second)}/s`,
    left > 0 && t("left", { time: duration(left) }),
  ];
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
        className="relative ms-auto flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 hover:bg-(--color-surface-3) hover:text-(--text)"
      >
        {active > 0 && <Spinner />}
        {running ? (
          <>
            <span className="max-w-64 truncate font-medium text-(--text)">{baseName(running.source)}</span>
            <span className="tabular-nums">{facts!.filter(Boolean).join(" · ")}</span>
            {active > 1 && (
              <span className="rounded-full border border-(--color-border-strong) px-1.5">+{active - 1}</span>
            )}
            <span aria-hidden className="absolute inset-x-2 -bottom-0.5 h-0.5 overflow-hidden rounded-full bg-(--color-surface-3)">
              <span className="block h-full bg-(--color-accent) transition-[width] duration-500" style={{ width: `${part * 100}%` }} />
            </span>
          </>
        ) : active > 0 ? (
          t("status_running", { count: active })
        ) : (
          t("status_nothing")
        )}
        <ChevronUp size={12} aria-hidden />
      </button>
    </div>
  );
}
