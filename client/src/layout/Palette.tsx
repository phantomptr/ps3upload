import { Cable, Disc3, FolderCog, FolderUp, Gamepad2, type LucideIcon, Moon, PackagePlus, Plus, Search, Sun } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Console } from "../api";
import { find, libraryCards, knownItems } from "../library";
import { go, type Screen, SCREENS } from "../nav";
import { t } from "../strings";

interface Item {
  key: string;
  group: string;
  icon: LucideIcon;
  label: string;
  /** Said behind the label, and searched too. */
  more?: string;
  run: () => void;
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** Finds a screen, something to do, a game or another PS3 by its name. */
export function Palette(p: {
  consoles: Console[];
  console: Console | undefined;
  dark: boolean;
  onChoose: (id: string) => void;
  onAdd: () => void;
  onTheme: () => void;
  onClose: () => void;
}) {
  const [words, setWords] = useState("");
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  // Not useEffect: see Dialog.
  useLayoutEffect(() => {
    const dialog = box.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const all: Item[] = [
    ...(Object.keys(SCREENS) as Screen[])
      .filter((s) => s !== "more")
      .map((s) => ({
        key: s,
        group: t("palette_screens"),
        icon: SCREENS[s].icon,
        label: t(SCREENS[s].label),
        run: () => go(s),
      })),
    ...(p.console
      ? [
          { key: "do-package", icon: PackagePlus, label: t("choose_package"), run: () => go("send", { open: "package" }) },
          { key: "do-files", icon: FolderUp, label: t("send_files"), run: () => go("send", { open: "files" }) },
          { key: "do-disc", icon: Disc3, label: t("send_disc"), run: () => go("send", { open: "disc" }) },
          { key: "do-game", icon: FolderCog, label: t("game_folder_open"), run: () => go("send", { open: "game" }) },
        ].map((one) => ({ ...one, group: t("palette_actions") }))
      : []),
    { key: "do-add", group: t("palette_actions"), icon: Plus, label: t("add_ps3"), run: p.onAdd },
    {
      key: "do-theme",
      group: t("palette_actions"),
      icon: p.dark ? Sun : Moon,
      label: t(p.dark ? "theme_to_light" : "theme_to_dark"),
      run: p.onTheme,
    },
    ...(p.consoles.length > 1
      ? p.consoles.map((c) => ({
          key: c.id,
          group: t("connection_all"),
          icon: Cable,
          label: c.name,
          more: c.host,
          run: () => p.onChoose(c.id),
        }))
      : []),
  ];
  const wanted = words.trim().toLowerCase();
  const games: Item[] = wanted
    ? find(libraryCards(knownItems(p.console?.id)), wanted)
        .slice(0, 6)
        .map((g) => ({
          key: g.path,
          group: t("nav_games"),
          icon: g.group === "disc" ? Disc3 : Gamepad2,
          label: g.title,
          more: g.id ?? undefined,
          run: () => go("games", { game: g.path }),
        }))
    : [];
  const found = [...all.filter((i) => `${i.label} ${i.more ?? ""}`.toLowerCase().includes(wanted)), ...games];
  const chosen = Math.min(at, found.length - 1);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [chosen, words]);
  const run = (item: Item | undefined) => {
    if (!item) return;
    p.onClose();
    item.run();
  };

  return (
    <dialog
      ref={box}
      className="sheet palette"
      aria-label={t("search")}
      onCancel={(e) => {
        e.preventDefault();
        p.onClose();
      }}
      onClick={(e) => e.target === box.current && p.onClose()}
    >
      <div className="flex items-center gap-3 border-b border-(--line) px-5">
        <Search size={18} aria-hidden className="shrink-0 text-(--muted)" />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={found.length ? `${id}-${chosen}` : undefined}
          aria-label={t("search")}
          placeholder={t("search_hint")}
          autoComplete="off"
          spellCheck={false}
          value={words}
          className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none"
          onChange={(e) => {
            setWords(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step && found.length) {
              e.preventDefault();
              setAt((chosen + step + found.length) % found.length);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              run(found[chosen]);
            }
          }}
        />
      </div>
      {found.length === 0 && (
        <p role="status" className="px-5 py-10 text-center text-(--muted)">
          {t("search_none", { words: words.trim() })}
        </p>
      )}
      <ul ref={list} id={id} role="listbox" aria-label={t("search")} className="min-h-0 overflow-y-auto p-2">
        {found.map((item, i) => (
          <li key={item.key} role="presentation">
            {item.group !== found[i - 1]?.group && (
              <p aria-hidden className="px-3 pt-3 pb-1 text-[0.6875rem] font-medium tracking-[0.08em] text-(--muted) uppercase">
                {item.group}
              </p>
            )}
            <div
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === chosen}
              onPointerMove={() => i !== chosen && setAt(i)}
              onClick={() => run(item)}
              className="flex min-h-10 cursor-pointer items-center gap-3 rounded-(--radius-field) px-3 aria-selected:bg-(--pill)"
            >
              <item.icon size={17} aria-hidden className="shrink-0 text-(--accent)" />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.more && <span className="text-xs text-(--muted)">{item.more}</span>}
            </div>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
