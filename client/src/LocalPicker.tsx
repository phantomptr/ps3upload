import { ArrowUp, ChevronRight, Download, File, FileText, Folder, FolderKey, FolderPlus, HardDrive, History, House, Monitor, Pencil, Search, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, EngineGone, type LocalEntry, type LocalFolder, type Place } from "./api";
import { android, handOver, handsOver } from "./device";
import { baseName, crumbsOf, isTop, place, size } from "./format";
import { t } from "./strings";
import { ActionError, Button, IconButton, useAction } from "./ui";

const KEY = "ps3upload.local";
const PLACES = { home: House, documents: FileText, desktop: Monitor, downloads: Download, drive: HardDrive } as const;

const placeName = (p: Place) => (p.kind === "drive" ? p.name : t(`place_${p.kind}`));
const SORT = "ps3upload.local.sort";
const SORTS = ["name", "date", "size"] as const;
type Sort = (typeof SORTS)[number];
/** So many folders of the way are shown. */
const SHOWN = 3;

const BEFORE = "ps3upload.local.before";
const usedBefore = (): string[] => {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(BEFORE) ?? "[]");
    return Array.isArray(all) ? all.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
};
/** Somebody chose this folder, or a file in it: it is offered again. */
export const used = (path: string) =>
  localStorage.setItem(BEFORE, JSON.stringify([path, ...usedBefore().filter((p) => p !== path)].slice(0, 5)));

/** Files and folders of this computer. With `chosen` they can be ticked; without, it only shows
 *  folders and the open one is the choice. */
export function LocalPicker({
  chosen,
  onChosen,
  onFolder,
  filter,
  filesOnly = false,
}: {
  chosen?: LocalEntry[];
  onChosen?: (entries: LocalEntry[]) => void;
  onFolder?: (path: string) => void;
  filter?: (entry: LocalEntry) => boolean;
  /** Folders can be opened but not ticked. */
  filesOnly?: boolean;
}) {
  const [folder, setFolder] = useState<LocalFolder | null>(null);
  const { run, error } = useAction();
  const hand = useAction();
  const input = useRef<HTMLInputElement>(null);
  /** Handed over by this phone or browser: the engine has them now. */
  const [brought, setBrought] = useState<LocalEntry[]>([]);
  const [progress, setProgress] = useState(0);
  const [places, setPlaces] = useState<Place[]>([]);
  /** What is typed in place of the folder's path. */
  const [typed, setTyped] = useState<string | null>(null);
  /** The name of a new folder. */
  const [naming, setNaming] = useState<string | null>(null);
  const [words, setWords] = useState("");
  const [sort, setSort] = useState<Sort>(() => SORTS.find((s) => s === localStorage.getItem(SORT) && (s !== "size" || chosen)) ?? "name");
  const [before] = useState(() => (handsOver() ? [] : usedBefore()));
  const [granted, setGranted] = useState(() => android()?.filesGranted() ?? true);

  /** Cancelled: nothing more is handed over. */
  const leaving = useRef(new AbortController());
  useEffect(() => {
    if (leaving.current.signal.aborted) leaving.current = new AbortController();
    return () => leaving.current.abort();
  }, []);
  const latest = useRef(0);

  const open = (path: string | null) =>
    run(async () => {
      // A slow answer for a folder that was left must not replace the one that is open.
      const mine = ++latest.current;
      // The folder of last time may be gone.
      const next = await api.local(path).catch((e) => {
        if (folder && mine === latest.current) throw e;
        return api.local(null);
      });
      if (mine !== latest.current) return;
      setFolder(next);
      setTyped(null);
      setNaming(null);
      setWords("");
      onChosen?.([]);
      onFolder?.(next.path);
      localStorage.setItem(KEY, next.path);
    });

  // Once, when it appears.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    void open(localStorage.getItem(KEY));
    void api.places().then(setPlaces, () => undefined);
  }, []);

  // Android asks on a page of its own; look again when the app is back.
  useEffect(() => {
    if (granted) return;
    const look = () => {
      if (document.hidden || !android()?.filesGranted()) return;
      setGranted(true);
      void open(null);
    };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [granted]);

  const bring = (files: File[]) =>
    hand.run(async () => {
      let picked = chosen?.filter((c) => brought.some((b) => b.path === c.path)) ?? [];
      for (const [i, file] of files.entries()) {
        const at = (part: number) => setProgress(Math.floor(((i + part) / files.length) * 100));
        at(0);
        const entry = await handOver(file, at, leaving.current.signal).catch((e: Error) => {
          throw e.message ? e : new EngineGone();
        });
        if (leaving.current.signal.aborted) return;
        setBrought((before) => [entry, ...before]);
        if (!filter || filter(entry)) onChosen?.((picked = [...picked, entry]));
      }
    });

  const make = () => {
    const name = naming?.trim();
    if (!folder || !name) return;
    void run(async () => {
      const made = await api.localMkdir(folder.path, name);
      await open(made.path);
    });
  };

  const wanted = words.trim().toLowerCase();
  const inFolder = (folder?.entries.filter((e) => e.dir || (chosen && (!filter || filter(e)))) ?? []).filter((e) => e.name.toLowerCase().includes(wanted));
  // Folders stay before files. By name is how they come.
  const sorted =
    sort === "name"
      ? inFolder
      : inFolder.toSorted((a, b) => Number(b.dir) - Number(a.dir) || (sort === "size" ? b.size - a.size : (b.changed ?? 0) - (a.changed ?? 0)));
  const shown = [...brought.filter((e) => chosen && (!filter || filter(e))), ...sorted];
  const crumbs = folder ? crumbsOf(folder.path, places.find((p) => p.kind === "home")?.path ?? null, t("place_home")) : [];
  const toggle = (entry: LocalEntry) => {
    const on = chosen?.some((c) => c.path === entry.path);
    if (!on && folder) used(folder.path);
    onChosen?.(on ? chosen!.filter((c) => c.path !== entry.path) : [...(chosen ?? []), entry]);
  };

  return (
    <div>
      {chosen && handsOver() && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length > 0) void bring(files);
            }}
          />
          <Button
            icon={<Smartphone size={16} />}
            busy={hand.busy}
            onClick={() => input.current?.click()}
          >
            {hand.busy ? t("bring_busy", { percent: progress }) : t("bring_files")}
          </Button>
          {!granted && (
            <Button icon={<FolderKey size={16} />} onClick={() => android()?.askForFiles()}>
              {t("bring_allow")}
            </Button>
          )}
          <p className="w-full text-xs text-(--muted)">
            {t(granted ? "bring_about" : "bring_allow_about")}
          </p>
          <ActionError text={hand.error} />
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-(--line)">
        <div className="flex items-center gap-1 border-b border-(--line) p-1.5">
          <IconButton label={t("up")} disabled={!folder?.parent || isTop(folder.path)} onClick={() => void open(folder!.parent)}>
            <ArrowUp size={18} />
          </IconButton>
          {typed !== null ? (
            <input
              dir="ltr"
              className="field min-w-0 flex-1 py-1!"
              autoFocus
              aria-label={t("picker_path")}
              title={t("picker_path")}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  // Only out of here, not out of the window.
                  e.preventDefault();
                  e.stopPropagation();
                  setTyped(null);
                }
                if (e.key !== "Enter" || !typed.trim()) return;
                e.preventDefault();
                void open(typed.trim());
              }}
              onBlur={() => setTyped(null)}
            />
          ) : (
            <nav dir="ltr" aria-label={t("picker_where")} title={folder?.path} className="flex min-w-0 flex-1 items-center overflow-hidden">
              {crumbs.length > SHOWN && <span className="shrink-0 px-1 text-(--muted)">…</span>}
              {crumbs.slice(-SHOWN).map((c, n) => (
                <span key={c.path} className="flex min-w-0 items-center last:shrink-0 last:max-w-[70%]">
                  {n > 0 && <ChevronRight size={14} aria-hidden className="shrink-0 text-(--muted)" />}
                  <button
                    type="button"
                    aria-current={c.path === folder?.path ? "location" : undefined}
                    onClick={() => void open(c.path)}
                    className="min-h-8 min-w-0 truncate rounded-md px-1.5 text-(--muted) hover:bg-(--hover) aria-[current]:font-semibold aria-[current]:text-(--color-text)"
                  >
                    {c.name}
                  </button>
                </span>
              ))}
            </nav>
          )}
          {!handsOver() && typed === null && (
            <IconButton label={t("picker_path")} onClick={() => setTyped(folder?.path ?? "")}>
              <Pencil size={16} />
            </IconButton>
          )}
          {onFolder && (
            <IconButton label={t("new_folder")} disabled={!folder} onClick={() => setNaming("")}>
              <FolderPlus size={18} />
            </IconButton>
          )}
        </div>
        <div className="flex h-80">
          <div className="hidden w-44 shrink-0 overflow-y-auto border-e border-(--line) p-1.5 sm:block">
            {places.map((p) => (
              <Side key={p.path} icon={PLACES[p.kind]} on={folder?.path === p.path} path={p.path} onClick={() => void open(p.path)}>
                {placeName(p)}
              </Side>
            ))}
            {before.length > 0 && <p className="px-2 pt-3 pb-1 text-xs font-medium text-(--muted)">{t("run_used")}</p>}
            {before.map((path) => (
              <Side key={path} icon={History} on={folder?.path === path} path={path} onClick={() => void open(path)}>
                {baseName(place(path))}
              </Side>
            ))}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            {places.length > 1 && !handsOver() && (
              <div className="flex shrink-0 gap-2 overflow-x-auto p-2 sm:hidden">
                {places.map((p) => {
                  const Icon = PLACES[p.kind];
                  return (
                    <button key={p.path} type="button" title={p.path} aria-pressed={folder?.path === p.path} onClick={() => void open(p.path)} className="chip min-h-8 shrink-0 gap-1.5 px-3 text-xs font-medium">
                      <Icon size={14} aria-hidden className="text-(--muted)" />
                      {placeName(p)}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex shrink-0 items-center gap-2 p-2">
              <label className="relative min-w-0 flex-1">
                <Search size={15} aria-hidden className="absolute start-3 top-1/2 -translate-y-1/2 text-(--muted)" />
                <input
                  type="search"
                  className="field rounded-full! ps-9! py-1!"
                  aria-label={t("picker_find")}
                  placeholder={t("picker_find")}
                  value={words}
                  onChange={(e) => setWords(e.target.value)}
                />
              </label>
              <select
                className="field w-auto! shrink-0 rounded-full! py-1! text-xs!"
                aria-label={t("games_sort")}
                value={sort}
                onChange={(e) => {
                  setSort(e.target.value as Sort);
                  localStorage.setItem(SORT, e.target.value);
                }}
              >
                {SORTS.filter((s) => s !== "size" || chosen).map((s) => (
                  <option key={s} value={s}>
                    {t(`games_by_${s}`)}
                  </option>
                ))}
              </select>
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto border-t border-(--line)">
              {naming !== null && (
                <li className="flex items-center gap-2 px-3 py-1.5">
                  <FolderPlus size={16} aria-hidden className="shrink-0 text-(--accent)" />
                  <input
                    autoFocus
                    className="field min-w-0 flex-1 py-1!"
                    aria-label={t("new_folder")}
                    placeholder={t("new_folder")}
                    value={naming}
                    onChange={(e) => setNaming(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setNaming(null);
                      }
                      // While an input method is open, Enter only takes its word.
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        make();
                      }
                    }}
                  />
                  <Button disabled={!naming.trim()} onClick={make}>
                    {t("picker_make")}
                  </Button>
                </li>
              )}
              {shown.map((entry) => (
                <li key={entry.path} className="flex items-center hover:bg-(--hover) has-checked:bg-(--color-accent-soft)">
                  {chosen && !(filesOnly && entry.dir) && (
                    <input
                      type="checkbox"
                      aria-label={entry.name}
                      className="ms-3 size-4 accent-(--color-accent-solid)"
                      checked={chosen.some((c) => c.path === entry.path)}
                      onChange={() => toggle(entry)}
                    />
                  )}
                  <button
                    type="button"
                    className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 px-3 text-start"
                    onClick={() => (entry.dir ? void open(entry.path) : toggle(entry))}
                  >
                    {entry.dir ? (
                      <Folder size={17} className="shrink-0 fill-(--color-accent-soft) text-(--accent)" aria-hidden />
                    ) : (
                      <File size={17} className="shrink-0 text-(--muted)" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate" title={entry.name}>
                      {entry.name}
                    </span>
                    {!!entry.changed && (
                      <span className="hidden shrink-0 text-xs text-(--muted) tabular-nums md:block">
                        {new Date(entry.changed).toLocaleDateString(document.documentElement.lang || undefined, { dateStyle: "medium" })}
                      </span>
                    )}
                    {!entry.dir && <span className="w-16 shrink-0 text-end text-xs text-(--muted) tabular-nums">{size(entry.size)}</span>}
                    {entry.dir && <ChevronRight size={15} aria-hidden className="shrink-0 text-(--muted) rtl:rotate-180" />}
                  </button>
                </li>
              ))}
              {folder && shown.length === 0 && naming === null && (
                <li className="p-8 text-center text-(--muted)">{t(words.trim() ? "picker_not_found" : onFolder ? "picker_empty" : "folder_empty")}</li>
              )}
            </ul>
          </div>
        </div>
      </div>
      {onFolder && folder && (
        <p className="mt-3 flex items-start gap-2 text-sm">
          <Folder size={16} aria-hidden className="mt-0.5 shrink-0 text-(--accent)" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{t("picker_chosen", { path: place(folder.path) })}</span>
        </p>
      )}
      <ActionError text={error} />
    </div>
  );
}

function Side({ icon: Icon, on, path, onClick, children }: { icon: typeof Folder; on: boolean; path: string; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      title={path}
      aria-pressed={on}
      onClick={onClick}
      className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-start text-sm hover:bg-(--hover) aria-pressed:bg-(--pill) aria-pressed:font-medium"
    >
      <Icon size={16} aria-hidden className="shrink-0 text-(--muted)" />
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}
