import { FileArchive } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type GameFolder, type LocalEntry, type Unpacking } from "./api";
import { isDisc, isPackage, size } from "./format";
import { type Key, t } from "./strings";
import { ActionError, Button, Dialog, Field, useAction } from "./ui";

/** What is worth sending out of an archive: its packages (with the licences that lie beside them) or disc images,
 *  without the text files. */
export function worth(entries: LocalEntry[]): LocalEntry[] {
  const packages = entries.filter((e) => !e.dir && isPackage(e.name));
  if (packages.length > 0) return entries.filter((e) => packages.includes(e) || /\.(rap|rif|edat)$/i.test(e.name));
  const discs = entries.filter((e) => !e.dir && isDisc(e.name));
  return discs.length > 0 ? discs : entries;
}

/** Something the engine unpacks or fetches: how far it is, and what came out. */
function useWork(onDone: (entries: LocalEntry[], folder: string, open: () => boolean) => Promise<void> | void) {
  const [work, setWork] = useState<Unpacking | null>(null);
  const action = useAction();
  const { run } = action;
  const running = work?.state === "running";
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void api.unpacking().then((next) => next && setWork(next), () => undefined), 500);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (work?.state !== "done" || !work.folder) return;
    const folder = work.folder;
    // Cancelled meanwhile: what was unpacked is gone already.
    let open = true;
    void run(async () => {
      const { entries } = await api.local(folder);
      if (open) await done.current(entries, folder, () => open);
    });
    return () => {
      open = false;
    };
  }, [work, run]);
  return {
    work,
    running,
    busy: action.busy || running,
    error: work?.state === "failed" ? work.error : action.error,
    begin: (start: () => Promise<Unpacking>) => run(async () => setWork(await start())),
    stop: () => void api.endUnpacking().catch(() => undefined),
  };
}

function Progress({ work, text }: { work: Unpacking; text: Key }) {
  return (
    <div className="mt-4" role="status">
      <progress className="w-full accent-(--color-accent)" value={work.bytes_total ? work.bytes_done : undefined} max={work.bytes_total || undefined} />
      <p className="mt-1 text-xs text-(--muted) tabular-nums">{t(text, { done: size(work.bytes_done), total: work.bytes_total ? size(work.bytes_total) : "?" })}</p>
    </div>
  );
}

/** Unpacks a .zip or .7z on this device and hands on what was in it. */
export function UnpackDialog({
  archive,
  onAsIs,
  onFound,
  onClose,
}: {
  archive: LocalEntry;
  onAsIs: () => void;
  onFound: (what: LocalEntry[] | GameFolder) => void;
  onClose: () => void;
}) {
  const it = useWork(async (entries, folder, open) => {
    const game = await api.inspectGameFolder(folder).catch(() => null);
    if (open()) onFound(game ?? worth(entries));
  });
  const stop = () => {
    it.stop();
    onClose();
  };
  return (
    <Dialog
      title={archive.name}
      onClose={stop}
      footer={
        <>
          <Button onClick={stop}>{t("cancel")}</Button>
          {!it.running && <Button onClick={onAsIs}>{t("unpack_not")}</Button>}
          <Button look="primary" busy={it.busy} onClick={() => it.begin(() => api.unpack(archive.path))}>
            {t("unpack")}
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <FileArchive size={22} aria-hidden className="mt-0.5 shrink-0 text-(--accent)" />
        <p className="text-(--muted)">{t("unpack_body")}</p>
      </div>
      {it.running && it.work && <Progress work={it.work} text="unpack_running" />}
      <ActionError text={it.error} />
    </Dialog>
  );
}

/** Gets a file from a link onto this device and hands it on. */
export function LinkDialog({ onFound, onClose }: { onFound: (entries: LocalEntry[]) => void; onClose: () => void }) {
  const [link, setLink] = useState("");
  const it = useWork(onFound);
  const stop = () => {
    it.stop();
    onClose();
  };
  return (
    <Dialog
      title={t("link_title")}
      onClose={stop}
      footer={
        <>
          <Button onClick={stop}>{t("cancel")}</Button>
          <Button look="primary" busy={it.busy} disabled={!link.trim()} onClick={() => it.begin(() => api.fetchLink(link))}>
            {t("link_get")}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-(--muted)">{t("link_body")}</p>
      <Field
        label={t("link_label")}
        type="url"
        dir="ltr"
        placeholder="https://"
        autoFocus
        value={link}
        disabled={it.busy}
        onChange={(e) => setLink(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && link.trim() && !it.busy && void it.begin(() => api.fetchLink(link))}
      />
      {it.running && it.work && (
        <>
          <p className="font-medium [overflow-wrap:anywhere]">{it.work.name}</p>
          <Progress work={it.work} text="link_running" />
        </>
      )}
      <ActionError text={it.error} />
    </Dialog>
  );
}
