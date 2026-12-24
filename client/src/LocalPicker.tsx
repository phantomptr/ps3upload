import { ArrowUp, File, Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type LocalEntry, type LocalFolder } from "./api";
import { size } from "./format";
import { t } from "./strings";
import { ActionError, IconButton, useAction } from "./ui";

const KEY = "ps3upload.local";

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

  const open = (path: string | null) =>
    run(async () => {
      // The folder of last time may be gone.
      const next = await api.local(path).catch((e) => {
        if (folder) throw e;
        return api.local(null);
      });
      setFolder(next);
      onChosen?.([]);
      onFolder?.(next.path);
      localStorage.setItem(KEY, next.path);
    });

  // Once, when it appears.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void open(localStorage.getItem(KEY)), []);

  const shown = folder?.entries.filter((e) => e.dir || (chosen && (!filter || filter(e)))) ?? [];
  const toggle = (entry: LocalEntry) => {
    const on = chosen?.some((c) => c.path === entry.path);
    onChosen?.(on ? chosen!.filter((c) => c.path !== entry.path) : [...(chosen ?? []), entry]);
  };

  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <IconButton
          label={t("up")}
          disabled={!folder?.parent}
          onClick={() => void open(folder!.parent)}
        >
          <ArrowUp size={18} />
        </IconButton>
        <span className="min-w-0 flex-1 truncate text-(--muted)" title={folder?.path}>
          {folder?.path}
        </span>
      </div>
      <ul className="h-72 overflow-y-auto rounded-lg border border-(--line)">
        {shown.map((entry) => (
          <li key={entry.path} className="flex items-center hover:bg-(--hover)">
            {chosen && !(filesOnly && entry.dir) && (
              <input
                type="checkbox"
                aria-label={entry.name}
                className="ml-3 size-4 accent-(--color-accent-solid)"
                checked={chosen.some((c) => c.path === entry.path)}
                onChange={() => toggle(entry)}
              />
            )}
            <button
              type="button"
              className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-3 text-left"
              onClick={() => (entry.dir ? void open(entry.path) : toggle(entry))}
            >
              {entry.dir ? (
                <Folder size={16} className="shrink-0 text-(--accent)" aria-hidden />
              ) : (
                <File size={16} className="shrink-0 text-(--muted)" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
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
