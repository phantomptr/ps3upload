import { ArrowUp, ChevronRight, File, Folder, FolderTree } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorText, type RemoteEntry } from "./api";
import { join, size } from "./format";
import { folderHint, placeName } from "./places";
import { t } from "./strings";
import { Button, Card, IconButton, Notice, Spinner } from "./ui";

const TOP = "/dev_hdd0";
/** What was measured stays known until the window closes; the PS3 needs a while for a large folder. */
const known = new Map<string, { bytes: number; whole: boolean } | null>();

/** What takes the most room, folder by folder. */
export function LargestCard({ console, openFolder }: { console: string; openFolder: (path: string) => void }) {
  const [path, setPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<RemoteEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const key = (name: string) => `${console} ${path === null ? "" : join(path, name)}`;

  useEffect(() => {
    if (path === null) return;
    let on = true;
    setEntries(null);
    setProblem(null);
    void (async () => {
      try {
        const { entries } = await api.files(console, path);
        if (!on) return;
        setEntries(entries);
        const folders = entries.filter((e) => e.dir && !known.get(`${console} ${join(path, e.name)}`));
        setLeft(folders.length);
        for (const f of folders) {
          const got = await api.measure(console, join(path, f.name)).catch(() => null);
          if (!on) return;
          known.set(`${console} ${join(path, f.name)}`, got);
          setLeft((n) => n - 1);
        }
      } catch (e) {
        if (on) setProblem(errorText(e));
      }
    })();
    return () => {
      on = false;
    };
  }, [console, path]);

  const bytes = (e: RemoteEntry) => (e.dir ? known.get(key(e.name))?.bytes : e.size);
  const sorted = (entries ?? []).toSorted((a, b) => (bytes(b) ?? -1) - (bytes(a) ?? -1));
  const most = Math.max(1, ...sorted.map((e) => bytes(e) ?? 0));
  return (
    <Card icon={FolderTree} title={t("largest_title")}>
      {path === null ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-48 flex-1 text-(--muted)">{t("largest_about")}</p>
          <Button onClick={() => setPath(TOP)}>{t("largest_go")}</Button>
        </div>
      ) : (
        <>
          <div className="mb-2 flex items-center gap-2">
            <IconButton label={t("up")} disabled={path === TOP} onClick={() => setPath(path.slice(0, path.lastIndexOf("/")))}>
              <ArrowUp size={18} />
            </IconButton>
            <p className="min-w-0 flex-1 truncate font-medium" title={path}>
              {placeName(path)}
            </p>
            {left > 0 && (
              <span className="flex items-center gap-2 text-xs text-(--muted)">
                <Spinner /> {t("newer_looking", { left })}
              </span>
            )}
            <Button look="quiet" onClick={() => openFolder(path)}>
              {t("games_folder")}
            </Button>
          </div>
          {problem && <Notice>{problem}</Notice>}
          <ul className="max-h-96 overflow-y-auto">
            {!entries && !problem && (
              <li className="grid place-items-center py-6">
                <Spinner />
              </li>
            )}
            {sorted.slice(0, 200).map((e) => {
              const much = bytes(e);
              const inside = (
                <>
                  <span aria-hidden className="absolute inset-y-1 start-0 rounded-md bg-(--color-accent-soft)" style={{ width: `${((much ?? 0) / most) * 100}%` }} />
                  {e.dir ? <Folder size={16} aria-hidden className="relative shrink-0 text-(--accent)" /> : <File size={16} aria-hidden className="relative shrink-0 text-(--muted)" />}
                  <span className="relative min-w-0 flex-1 truncate" title={e.name}>
                    {e.name}
                    {folderHint(join(path, e.name)) && <span className="ms-2 text-xs text-(--muted)">{folderHint(join(path, e.name))}</span>}
                  </span>
                  <bdi className="relative shrink-0 text-xs text-(--muted) tabular-nums">{much !== undefined ? `${e.dir && !known.get(key(e.name))?.whole ? "≥ " : ""}${size(much)}` : known.has(key(e.name)) ? "?" : "…"}</bdi>
                </>
              );
              const row = "relative flex min-h-10 w-full items-center gap-2.5 px-2 text-start";
              return (
                <li key={e.name}>
                  {e.dir ? (
                    <button type="button" className={`${row} rounded-md hover:bg-(--hover)`} onClick={() => setPath(join(path, e.name))}>
                      {inside}
                      <ChevronRight size={15} aria-hidden className="relative shrink-0 text-(--muted) rtl:rotate-180" />
                    </button>
                  ) : (
                    <div className={row}>{inside}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Card>
  );
}
