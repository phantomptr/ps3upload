import { FileArchive } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type GameFolder, type LocalEntry, type Unpacking } from "./api";
import { isDisc, isPackage, size } from "./format";
import { t } from "./strings";
import { ActionError, Button, Dialog, useAction } from "./ui";

/** What is worth sending out of an archive: its packages (with the licences that lie beside them) or disc images,
 *  without the text files. */
export function worth(entries: LocalEntry[]): LocalEntry[] {
  const packages = entries.filter((e) => !e.dir && isPackage(e.name));
  if (packages.length > 0) return entries.filter((e) => packages.includes(e) || /\.(rap|rif|edat)$/i.test(e.name));
  const discs = entries.filter((e) => !e.dir && isDisc(e.name));
  return discs.length > 0 ? discs : entries;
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
  const [work, setWork] = useState<Unpacking | null>(null);
  const { busy, error, run } = useAction();
  const running = work?.state === "running";
  const found = useRef(onFound);
  found.current = onFound;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void api.unpacking().then((next) => next && setWork(next), () => undefined), 500);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (work?.state !== "done" || !work.folder) return;
    const folder = work.folder;
    void run(async () => {
      const game = await api.inspectGameFolder(folder).catch(() => null);
      found.current(game ?? worth((await api.local(folder)).entries));
    });
  }, [work, run]);

  const stop = () => {
    void api.endUnpacking().catch(() => undefined);
    onClose();
  };
  return (
    <Dialog
      title={archive.name}
      onClose={stop}
      footer={
        <>
          <Button onClick={stop}>{t("cancel")}</Button>
          {!running && <Button onClick={onAsIs}>{t("unpack_not")}</Button>}
          <Button look="primary" busy={busy || running} onClick={() => run(async () => setWork(await api.unpack(archive.path)))}>
            {t("unpack")}
          </Button>
        </>
      }
    >
      <div className="flex items-start gap-3">
        <FileArchive size={22} aria-hidden className="mt-0.5 shrink-0 text-(--accent)" />
        <p className="text-(--muted)">{t("unpack_body")}</p>
      </div>
      {running && (
        <div className="mt-4" role="status">
          <progress className="w-full accent-(--color-accent)" value={work.bytes_done} max={work.bytes_total || undefined} />
          <p className="mt-1 text-xs text-(--muted) tabular-nums">{t("unpack_running", { done: size(work.bytes_done), total: size(work.bytes_total) })}</p>
        </div>
      )}
      <ActionError text={work?.state === "failed" ? work.error : error} />
    </Dialog>
  );
}
