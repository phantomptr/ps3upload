import { Bell, CircleAlert, CircleCheck, Info, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { href } from "../nav";
import { clearNotices, dismiss, type Note, readAll, useNotices, useToasts } from "../notices";
import { t } from "../strings";

const TONE = {
  good: { icon: CircleCheck, color: "var(--good)" },
  bad: { icon: CircleAlert, color: "var(--bad)" },
  info: { icon: Info, color: "var(--accent)" },
};

function Mark({ tone }: { tone: Note["tone"] }) {
  const { icon: Icon, color } = TONE[tone];
  return <Icon size={17} aria-hidden className="mt-0.5 shrink-0" style={{ color }} />;
}

/** The newest few, at the bottom right; on a phone at the top. */
export function Toasts() {
  const shown = useToasts();
  // Of a page in full screen only what is inside of that element is seen.
  const [full, setFull] = useState<Element | null>(null);
  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement);
    changed();
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  const all = (
    <div
      role="region"
      aria-label={t("notices")}
      aria-live="polite"
      className="pointer-events-none fixed z-60 flex flex-col gap-2 max-md:inset-x-3 max-md:top-[calc(env(safe-area-inset-top)+3.25rem)] md:end-5 md:bottom-12 md:w-96"
    >
      {shown.map((n) => (
        <div
          key={n.id}
          className="glass-float anim-toast pointer-events-auto flex items-start gap-3 rounded-(--radius-card) px-4 py-3"
          style={{ borderColor: `color-mix(in srgb, ${TONE[n.tone].color} 45%, transparent)` }}
        >
          <Mark tone={n.tone} />
          <Words note={n} onOpen={() => dismiss(n.id)} />
          <button
            type="button"
            aria-label={t("dismiss")}
            onClick={() => dismiss(n.id)}
            className="-me-1 shrink-0 rounded-full p-1 text-(--muted) hover:bg-(--color-surface-3) hover:text-(--text)"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
  return full && full !== document.documentElement ? createPortal(all, full) : all;
}

function Words({ note, onOpen, when }: { note: Note; onOpen: () => void; when?: string }) {
  const inside = (
    <>
      <span className="block text-sm font-medium">{note.title}</span>
      {note.body && <span className="mt-0.5 line-clamp-3 block text-xs text-(--muted)">{note.body}</span>}
      {when && <span className="mt-1 block text-[0.6875rem] text-(--muted)">{when}</span>}
    </>
  );
  const box = "min-w-0 flex-1 [overflow-wrap:anywhere]";
  return note.to ? (
    <a href={href(note.to)} onClick={onOpen} className={`${box} hover:underline`}>
      {inside}
    </a>
  ) : (
    <div className={box}>{inside}</div>
  );
}

const time = (at: number) =>
  new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/** The bell: what happened, also after its message is gone. */
export function Inbox({ small }: { small?: boolean }) {
  const kept = useNotices();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const unread = kept.filter((n) => !n.read).length;
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (box.current?.contains(e.target as Node)) return;
      setOpen(false);
      readAll();
    };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [open]);
  const close = () => {
    setOpen(false);
    readAll();
  };
  return (
    <div
      ref={box}
      className="md:relative"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        close();
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={unread ? t("notices_unread", { count: unread }) : t("notices")}
        title={t("notices")}
        aria-expanded={open}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        className={small ? "relative grid size-10 place-items-center rounded-full text-(--muted)" : "icon-orb-button relative"}
      >
        <Bell size={18} aria-hidden />
        {unread > 0 && (
          <span
            aria-hidden
            className="absolute -end-0.5 -top-0.5 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-(--color-accent-solid) px-1 text-[0.625rem] font-semibold text-white"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="glass-float anim-toast absolute z-40 flex max-h-[min(32rem,70dvh)] flex-col rounded-(--radius-panel) max-md:inset-x-3 max-md:top-14 md:end-0 md:top-full md:mt-2 md:w-96">
          <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
            <h2 className="font-semibold">{t("notices")}</h2>
            {kept.length > 0 && (
              <button
                type="button"
                onClick={clearNotices}
                className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-(--muted) hover:bg-(--color-surface-3) hover:text-(--text)"
              >
                <Trash2 size={13} aria-hidden />
                {t("notices_clear")}
              </button>
            )}
          </div>
          {kept.length === 0 ? (
            <p className="px-4 pt-4 pb-8 text-center text-(--muted)">{t("notices_none")}</p>
          ) : (
            <ul className="min-h-0 overflow-y-auto px-2 pb-2">
              {kept.map((n) => (
                <li
                  key={n.id}
                  className={`flex items-start gap-3 rounded-(--radius-field) px-3 py-2.5 ${n.read ? "" : "bg-(--color-surface)"}`}
                >
                  <Mark tone={n.tone} />
                  <Words note={n} onOpen={close} when={time(n.at)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
