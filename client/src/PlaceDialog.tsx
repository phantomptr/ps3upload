import { ArrowUp, Folder, FolderPlus, HardDrive } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText, type RemoteFolder } from "./api";
import { baseName, drive, join, size } from "./format";
import { driveName, placeName } from "./places";
import { t } from "./strings";
import { ActionError, Button, Dialog, IconButton, Skeletons, useAction } from "./ui";

/** The PS3's own drives, and the disc: nothing can be put there. */
const SYSTEM = /^dev_(flash|bdvd|blind|ps2disc)/;

/** Copies or moves things on the PS3 to a folder there. */
export function PlaceDialog({
  console,
  paths,
  moves,
  onClose,
  onStarted,
  onMoved,
}: {
  console: string;
  paths: string[];
  moves: boolean;
  onClose: () => void;
  /** It runs as a transfer now. */
  onStarted: () => void;
  /** Within one drive it is done at once. */
  onMoved: () => void;
}) {
  const [path, setPath] = useState("/");
  const [folder, setFolder] = useState<RemoteFolder | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  /** Those that are done already must not be asked for again when a later one failed. */
  const [left, setLeft] = useState(paths);
  const latest = useRef(0);

  const load = useCallback(async () => {
    // A slow answer for a folder that was left would be checked for "there already" in place of the open one.
    const mine = ++latest.current;
    setFolder(null);
    setProblem(null);
    try {
      const next = await api.files(console, path);
      if (mine === latest.current) setFolder(next);
    } catch (e) {
      if (mine === latest.current) setProblem(errorText(e));
    }
  }, [console, path]);
  useEffect(() => void load(), [load]);

  const dirs = folder?.entries.filter((e) => e.dir && !(path === "/" && SYSTEM.test(e.name)));
  const taken = left.map(baseName).filter((n) => folder?.entries.some((e) => e.name.toLowerCase() === n.toLowerCase()));
  const go = () =>
    run(async () => {
      // The PS3 renames at once, but never over something.
      const atOnce = moves && taken.length === 0 && left.every((p) => drive(p) === drive(path));
      for (const p of left) {
        await (atOnce ? api.rename(console, p, join(path, baseName(p))) : api.copy(console, p, path, moves));
        setLeft((all) => all.filter((one) => one !== p));
      }
      if (atOnce) return onMoved();
      onStarted();
    });

  return (
    <Dialog
      title={t(moves ? "move_to_title" : "copy_to_title")}
      onClose={left.length < paths.length && moves ? onMoved : onClose}
      busy={busy}
      footer={
        <>
          <Button disabled={busy} onClick={left.length < paths.length && moves ? onMoved : onClose}>{t("cancel")}</Button>
          <Button look="primary" busy={busy} disabled={!folder?.can_add} onClick={go}>
            {t(taken.length > 0 ? "replace" : moves ? "move_go" : "copy_go")}
          </Button>
        </>
      }
    >
      <p className="mb-4 text-(--muted)">{t(moves ? "move_to_body" : "copy_to_body")}</p>
      <div className="mb-2 flex items-center gap-2">
        <IconButton
          label={t("up")}
          disabled={path === "/"}
          onClick={() => setPath(path.slice(0, path.lastIndexOf("/")) || "/")}
        >
          <ArrowUp size={18} />
        </IconButton>
        <span dir={path === "/" ? undefined : "ltr"} className="min-w-0 flex-1 truncate text-(--muted)" title={path}>
          {path === "/" ? t("copy_open") : placeName(path)}
        </span>
        {folder?.can_add && (
          <IconButton label={t("new_folder")} onClick={() => setName(name === null ? "" : null)}>
            <FolderPlus size={18} />
          </IconButton>
        )}
      </div>
      {name !== null && (
        <form
          className="mb-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const made = join(path, name.trim());
              await api.makeDir(console, made);
              setName(null);
              setPath(made);
            });
          }}
        >
          <input
            className="field flex-1"
            autoFocus
            aria-label={t("new_name")}
            placeholder={t("new_name")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" disabled={busy || !name.trim() || /[/\\]/.test(name)}>
            {t("add")}
          </Button>
        </form>
      )}
      <ul className="h-64 overflow-y-auto rounded-lg border border-(--line)">
        {!folder && !problem && (
          <li role="status" aria-label={t("checking")} className="space-y-2 p-2">
            <Skeletons count={4} className="h-9" />
          </li>
        )}
        {dirs?.map((e) => {
            const Icon = path === "/" ? HardDrive : Folder;
            return (
              <li key={e.name}>
                <button
                  type="button"
                  className="flex min-h-10 w-full min-w-0 items-center gap-2.5 px-3 text-start hover:bg-(--hover)"
                  onClick={() => {
                    setName(null);
                    setPath(join(path, e.name));
                  }}
                >
                  <Icon size={16} className="shrink-0 text-(--accent)" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{path === "/" ? driveName(e.name) : e.name}</span>
                  {path === "/" && e.size > 0 && <span className="text-xs text-(--muted)">{t("free", { size: size(e.size) })}</span>}
                </button>
              </li>
            );
          })}
        {dirs?.length === 0 && (
          <li className="p-6 text-center text-(--muted)">{t("folder_empty")}</li>
        )}
      </ul>
      {taken.length > 0 && (
        <p className="mt-3 text-(--warn)">{t("there_already", { names: taken.slice(0, 3).join(", ") + (taken.length > 3 ? ", …" : "") })}</p>
      )}
      <ActionError text={problem ?? error} />
    </Dialog>
  );
}
