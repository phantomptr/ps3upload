import { ArrowUp, Download, File, Folder, FolderKey, HardDrive, House, Monitor, Smartphone } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, EngineGone, type LocalEntry, type LocalFolder, type Place } from "./api";
import { android, handOver, handsOver } from "./device";
import { isTop, place, size } from "./format";
import { t } from "./strings";
import { ActionError, Button, IconButton, useAction } from "./ui";

const KEY = "ps3upload.local";
const PLACES = { home: House, desktop: Monitor, downloads: Download, drive: HardDrive } as const;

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

  const inFolder = folder?.entries.filter((e) => e.dir || (chosen && (!filter || filter(e)))) ?? [];
  const shown = [...brought.filter((e) => chosen && (!filter || filter(e))), ...inFolder];
  const toggle = (entry: LocalEntry) => {
    const on = chosen?.some((c) => c.path === entry.path);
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
      <div className="mb-2 flex items-center gap-2">
        <IconButton
          label={t("up")}
          disabled={!folder?.parent || isTop(folder.path)}
          onClick={() => void open(folder!.parent)}
        >
          <ArrowUp size={18} />
        </IconButton>
        {handsOver() ? (
          <span dir="ltr" className="min-w-0 flex-1 truncate text-start text-(--muted)" title={folder?.path}>
            {folder && place(folder.path)}
          </span>
        ) : (
          <input
            dir="ltr"
            className="field min-w-0 flex-1"
            aria-label={t("picker_path")}
            title={t("picker_path")}
            autoComplete="off"
            spellCheck={false}
            value={typed ?? folder?.path ?? ""}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !typed?.trim()) return;
              e.preventDefault();
              void open(typed.trim());
            }}
            onBlur={() => setTyped(null)}
          />
        )}
      </div>
      {places.length > 1 && !handsOver() && (
        <div className="mb-2 flex gap-2 overflow-x-auto p-0.5">
          {places.map((p) => {
            const Icon = PLACES[p.kind];
            return (
              <button key={p.path} type="button" title={p.path} aria-pressed={folder?.path === p.path} onClick={() => void open(p.path)} className="chip min-h-8 shrink-0 gap-1.5 px-3 text-xs font-medium">
                <Icon size={14} aria-hidden className="text-(--muted)" />
                {p.kind === "drive" ? p.name : t(`place_${p.kind}`)}
              </button>
            );
          })}
        </div>
      )}
      <ul className="h-72 overflow-y-auto rounded-lg border border-(--line)">
        {shown.map((entry) => (
          <li key={entry.path} className="flex items-center hover:bg-(--hover)">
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
              className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 text-start"
              onClick={() => (entry.dir ? void open(entry.path) : toggle(entry))}
            >
              {entry.dir ? (
                <Folder size={16} className="shrink-0 text-(--accent)" aria-hidden />
              ) : (
                <File size={16} className="shrink-0 text-(--muted)" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate" title={entry.name}>{entry.name}</span>
              {!entry.dir && <span className="text-xs text-(--muted)">{size(entry.size)}</span>}
            </button>
          </li>
        ))}
        {folder && shown.length === 0 && (
          <li className="p-6 text-center text-(--muted)">{t("folder_empty")}</li>
        )}
      </ul>
      <ActionError text={error} />
    </div>
  );
}
