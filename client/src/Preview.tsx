import { Download } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorText, type RemoteEntry } from "./api";
import { size, stamp } from "./format";
import { t } from "./strings";
import { Button, Dialog, Spinner } from "./ui";

const PICTURE = /\.(png|jpe?g|gif|bmp)$/i;
const TEXT = /\.(txt|log|cfg|conf|ini|xml|json|md|nfo|cue|csv|html?|sh|yml|yaml|m3u8?|srt)$/i;
/** What can be looked at without copying it. */
export const canPreview = (e: RemoteEntry) => !e.dir && (PICTURE.test(e.name) || TEXT.test(e.name) || e.size === 0);

/** A look into a file on the PS3. */
export function Preview({ console, path, entry, onCopy, onClose }: { console: string; path: string; entry: RemoteEntry; onCopy: () => void; onClose: () => void }) {
  const picture = PICTURE.test(entry.name);
  const [found, setFound] = useState<{ text: string; whole: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (picture) return;
    let on = true;
    api.text(console, path).then(
      (f) => on && setFound(f),
      (e) => on && setProblem(errorText(e)),
    );
    return () => {
      on = false;
    };
  }, [console, path, picture]);
  return (
    <Dialog
      wide
      title={entry.name}
      onClose={onClose}
      footer={
        <>
          <Button icon={<Download size={16} />} onClick={onCopy}>
            {t("copy_here")}
          </Button>
          <Button look="primary" autoFocus onClick={onClose}>
            {t("close")}
          </Button>
        </>
      }
    >
      {problem ? (
        <p className="py-8 text-center text-(--muted)">{problem}</p>
      ) : picture ? (
        <img src={api.picture(console, { path, modified: entry.modified })} alt={entry.name} onError={() => setProblem(t("preview_none"))} className="mx-auto max-h-[60dvh] rounded-xl object-contain" />
      ) : !found ? (
        <p className="grid place-items-center py-10">
          <Spinner />
        </p>
      ) : (
        <>
          <pre dir="ltr" tabIndex={0} className="max-h-[60dvh] overflow-auto rounded-xl border border-(--line) bg-(--color-surface-3) p-4 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
            {found.text || t("preview_empty")}
          </pre>
          {!found.whole && <p className="mt-2 text-xs text-(--muted)">{t("preview_part")}</p>}
        </>
      )}
      <p className="mt-3 text-center text-xs text-(--muted)">{[stamp(entry.modified), size(entry.size)].filter(Boolean).join(" · ")}</p>
    </Dialog>
  );
}
