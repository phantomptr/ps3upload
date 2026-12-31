import { File, Folder } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorText } from "./api";
import { size } from "./format";
import { placeName } from "./places";
import { t } from "./strings";
import { Button, Dialog, Spinner } from "./ui";

/** Files of a whole drive by their name. */
export function FindDialog({ console, words, path, onOpen, onClose }: { console: string; words: string; path: string; onOpen: (folder: string) => void; onClose: () => void }) {
  const [hits, setHits] = useState<Awaited<ReturnType<typeof api.find>> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    api.find(console, words, path).then(
      (h) => on && setHits(h),
      (e) => on && setProblem(errorText(e)),
    );
    return () => {
      on = false;
    };
  }, [console, words, path]);
  return (
    <Dialog
      wide
      title={t("find_title", { words })}
      onClose={onClose}
      footer={
        <Button look="primary" autoFocus onClick={onClose}>
          {t("close")}
        </Button>
      }
    >
      {problem ? (
        <p className="py-6 text-(--bad)">{problem}</p>
      ) : !hits ? (
        <p role="status" className="flex items-center justify-center gap-3 py-10 text-(--muted)">
          <Spinner /> {t("find_running")}
        </p>
      ) : (
        <>
          {hits.found.length === 0 && <p className="py-8 text-center text-(--muted)">{t("picker_not_found")}</p>}
          <ul className="divide-y divide-(--line)">
            {hits.found.map((h) => {
              const cut = h.path.lastIndexOf("/");
              const Icon = h.dir ? Folder : File;
              return (
                <li key={h.path}>
                  <button type="button" className="flex min-h-12 w-full items-center gap-3 px-1 text-start hover:bg-(--hover)" onClick={() => onOpen(h.dir ? h.path : h.path.slice(0, cut))}>
                    <Icon size={17} aria-hidden className="shrink-0 text-(--accent)" />
                    <span className="min-w-0 flex-1" title={h.path}>
                      <span className="block truncate font-medium">{h.path.slice(cut + 1)}</span>
                      <span className="block truncate text-xs text-(--muted)">{placeName(h.path.slice(0, cut))}</span>
                    </span>
                    {!h.dir && <span className="shrink-0 text-xs text-(--muted) tabular-nums">{size(h.size)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {!hits.whole && <p className="mt-3 text-sm text-(--muted)">{t("find_more")}</p>}
        </>
      )}
    </Dialog>
  );
}
