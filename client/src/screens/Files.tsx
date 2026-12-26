import {
  ChevronRight,
  CopyPlus,
  Download,
  File,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderTree,
  HardDrive,
  Package,
  PackagePlus,
  Pencil,
  Ruler,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemoteEntry, type RemoteFolder } from "../api";
import { isPackage, join, size, stamp } from "../format";
import { FolderDialog } from "../FolderDialog";
import { notify } from "../notices";
import { PlaceDialog } from "../PlaceDialog";
import { SendDialog } from "../SendDialog";
import { t } from "../strings";
import {
  ActionError,
  Button,
  Confirm,
  Dialog,
  Empty,
  Field,
  IconButton,
  Menu,
  Notice,
  Page,
  Skeletons,
  useAction,
} from "../ui";

type Open =
  | { what: "send" | "folder" }
  | { what: "rename"; entry: RemoteEntry }
  | { what: "delete" | "copy" | "place" | "move"; names: string[] };

export function Files({
  console,
  path,
  onPath,
  onSent,
}: {
  console: Console;
  path: string;
  onPath: (path: string) => void;
  onSent: () => void;
}) {
  const [folder, setFolder] = useState<RemoteFolder | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [measured, setMeasured] = useState<Record<string, string>>({});
  const install = useAction();
  const latest = useRef(0);

  const load = useCallback(async () => {
    // A slow answer for a folder that was left must not replace the one that is open.
    const mine = ++latest.current;
    try {
      const next = await api.files(console.id, path);
      if (mine === latest.current) {
        setFolder(next);
        setProblem(null);
      }
    } catch (e) {
      if (mine === latest.current) setProblem(errorText(e));
    }
  }, [console.id, path]);

  useEffect(() => {
    setFolder(null);
    setProblem(null);
    setChosen(new Set());
    setMeasured({});
    void load();
  }, [load]);

  const parts = path.split("/").filter(Boolean);
  const close = () => setOpen(null);
  const changed = () => {
    close();
    setChosen(new Set());
    void load();
  };
  const picked = (folder?.entries ?? []).filter((e) => chosen.has(e.name));
  const names = picked.map((e) => e.name);
  const toggle = (name: string) => {
    const next = new Set(chosen);
    if (!next.delete(name)) next.add(name);
    setChosen(next);
  };
  const measure = (name: string) =>
    install.run(async () => {
      setMeasured((all) => ({ ...all, [name]: "…" }));
      try {
        const { bytes, files, folders, whole } = await api.measure(console.id, join(path, name));
        setMeasured((all) => ({ ...all, [name]: `${whole ? "" : "≥ "}${size(bytes)}` }));
        notify({
          tone: "info",
          title: t("size_of", { name, size: size(bytes) }),
          body: whole ? t("size_more", { files, folders }) : t("size_part"),
        });
      } catch (e) {
        setMeasured(({ [name]: _, ...rest }) => rest);
        throw e;
      }
    });

  return (
    <Page
      icon={FolderTree}
      title={t("nav_files")}
      about={t("files_about")}
      actions={
        folder?.can_add && (
          <>
            <Button icon={<FolderPlus size={16} />} onClick={() => setOpen({ what: "folder" })}>
              {t("new_folder")}
            </Button>
            <Button
              look="primary"
              icon={<Upload size={16} />}
              onClick={() => setOpen({ what: "send" })}
            >
              {t("send_here")}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <nav
          aria-label={t("nav_files")}
          className="card flex min-h-11 min-w-0 flex-wrap items-center rounded-[1.375rem]! px-3 py-0.5"
        >
          <Crumb label={t("drives")} last={parts.length === 0} onClick={() => onPath("/")} />
          {parts.map((part, i) => (
            <span key={i} className="flex min-w-0 items-center">
              <ChevronRight size={16} className="shrink-0 text-(--muted) rtl:rotate-180" aria-hidden />
              <Crumb
                label={part}
                last={i === parts.length - 1}
                onClick={() => onPath(`/${parts.slice(0, i + 1).join("/")}`)}
              />
            </span>
          ))}
        </nav>

      {problem && (
        <Notice action={<Button onClick={load}>{t("retry")}</Button>}>{problem}</Notice>
      )}
      {install.error && <Notice>{install.error}</Notice>}
      <p role="status" className={started ? "text-(--good)" : "sr-only"}>
        {started && t("install_started", { name: started })}
      </p>
      {folder && !folder.can_add && path !== "/" && (
        <p className="text-(--muted)">{t("read_only")}</p>
      )}
      {!folder && !problem && (
        <div role="status" aria-label={t("games_reading")} className="space-y-2">
          <Skeletons count={6} className="h-12" />
        </div>
      )}

      {folder && !problem && (
        <ul className="space-y-2">
          {folder.entries.length === 0 && (
            <li>
              <Empty icon={FolderOpen} title={t("folder_empty")}>
                {folder.can_add && (
                  <Button look="primary" icon={<Upload size={16} />} onClick={() => setOpen({ what: "send" })}>
                    {t("send_here")}
                  </Button>
                )}
              </Empty>
            </li>
          )}
          {folder.entries.map((entry) => {
            const full = join(path, entry.name);
            return (
              <li
                key={entry.name}
                className={`card flex items-center gap-1 pe-2 hover:bg-(--float) ${chosen.has(entry.name) ? "border-(--color-accent)/60!" : ""}`}
              >
                {path !== "/" && (
                  <label className="grid min-h-12 w-10 shrink-0 cursor-pointer place-items-center ps-2">
                    <input
                      type="checkbox"
                      aria-label={t("choose_entry", { name: entry.name })}
                      className="size-4 accent-(--color-accent-solid)"
                      checked={chosen.has(entry.name)}
                      onChange={() => toggle(entry.name)}
                    />
                  </label>
                )}
                {entry.dir ? (
                  <button
                    type="button"
                    className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-2 text-start"
                    onClick={() => onPath(full)}
                  >
                    <Info entry={entry} root={path === "/"} measured={measured[entry.name]} />
                  </button>
                ) : (
                  <div className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-2">
                    <Info entry={entry} root={false} />
                  </div>
                )}
                {!entry.dir && isPackage(entry.name) && (
                  <IconButton
                    label={`${t("install")}: ${entry.name}`}
                    disabled={install.busy}
                    onClick={() => {
                      setStarted(null);
                      void install.run(async () => {
                        await api.install(console.id, full);
                        setStarted(entry.name);
                      });
                    }}
                  >
                    <PackagePlus size={17} />
                  </IconButton>
                )}
                {path !== "/" && (
                  <Menu
                    label={t("more_for", { name: entry.name })}
                    items={[
                      { label: t("copy_here"), icon: Download, onClick: () => setOpen({ what: "copy", names: [entry.name] }) },
                      { label: t("copy_to"), icon: CopyPlus, onClick: () => setOpen({ what: "place", names: [entry.name] }) },
                      ...(entry.dir ? [{ label: t("show_size"), icon: Ruler, onClick: () => void measure(entry.name) }] : []),
                      ...(entry.can_change
                        ? [
                            { label: t("move_to"), icon: FolderInput, onClick: () => setOpen({ what: "move", names: [entry.name] }) },
                            { label: t("rename"), icon: Pencil, onClick: () => setOpen({ what: "rename", entry }) },
                            {
                              label: t("delete"),
                              icon: Trash2,
                              danger: true,
                              onClick: () => setOpen({ what: "delete", names: [entry.name] }),
                            },
                          ]
                        : []),
                    ]}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {open?.what === "send" && (
        <SendDialog console={console.id} into={path} onClose={close} onSent={onSent} />
      )}
      {open?.what === "folder" && (
        <NameDialog
          title={t("new_folder")}
          yes={t("add")}
          onClose={close}
          onName={async (name) => {
            await api.makeDir(console.id, join(path, name));
            changed();
          }}
        />
      )}
      {open?.what === "rename" && (
        <NameDialog
          title={t("rename")}
          yes={t("rename")}
          start={open.entry.name}
          onClose={close}
          onName={async (name) => {
            await api.rename(console.id, join(path, open.entry.name), join(path, name));
            changed();
          }}
        />
      )}
      {open?.what === "delete" && (
        <Confirm
          title={open.names.length > 1 ? t("delete_many", { count: open.names.length }) : t("delete_ask", { name: open.names[0]! })}
          body={t(
            open.names.length > 1
              ? "delete_many_body"
              : folder?.entries.find((e) => e.name === open.names[0])?.dir
                ? "delete_folder_body"
                : "delete_file_body",
          )}
          yes={t("delete")}
          onYes={async () => {
            try {
              for (const name of open.names) await api.remove(console.id, join(path, name));
            } finally {
              setChosen(new Set());
              await load();
            }
          }}
          onClose={close}
        />
      )}
      {open?.what === "copy" && (
        <FolderDialog
          onClose={close}
          onFolder={async (into) => {
            for (const name of open.names) await api.fetch(console.id, join(path, name), into);
            onSent();
          }}
        />
      )}
      {(open?.what === "place" || open?.what === "move") && (
        <PlaceDialog
          console={console.id}
          paths={open.names.map((name) => join(path, name))}
          moves={open.what === "move"}
          onClose={close}
          onStarted={onSent}
          onMoved={changed}
        />
      )}
      {names.length > 0 && (
        <div className="glass-float sticky bottom-4 z-30 mx-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[1.5rem] p-1.5 max-md:bottom-24">
          <span className="px-3 text-sm font-medium whitespace-nowrap tabular-nums max-md:px-2">{t("chosen", { count: names.length })}</span>
          <Button look="quiet" className="max-md:px-3!" icon={<Download size={16} />} onClick={() => setOpen({ what: "copy", names })}>
            <Words>{t("copy_here")}</Words>
          </Button>
          <Button look="quiet" className="max-md:px-3!" icon={<CopyPlus size={16} />} onClick={() => setOpen({ what: "place", names })}>
            <Words>{t("copy_to")}</Words>
          </Button>
          {picked.every((e) => e.can_change) && (
            <>
              <Button look="quiet" className="max-md:px-3!" icon={<FolderInput size={16} />} onClick={() => setOpen({ what: "move", names })}>
                <Words>{t("move_to")}</Words>
              </Button>
              <Button look="danger" className="max-md:px-3!" icon={<Trash2 size={16} />} onClick={() => setOpen({ what: "delete", names })}>
                <Words>{t("delete")}</Words>
              </Button>
            </>
          )}
          <IconButton label={t("choose_none")} onClick={() => setChosen(new Set())}>
            <X size={17} />
          </IconButton>
        </div>
      )}
      </div>
    </Page>
  );
}

/** On a phone only the icon shows. */
const Words = ({ children }: { children: string }) => <span className="max-md:sr-only">{children}</span>;

function Crumb({ label, last, onClick }: { label: string; last: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-current={last ? "page" : undefined}
      className={`min-h-9 max-w-60 truncate rounded-full px-2.5 hover:bg-(--hover) ${last ? "font-semibold" : "text-(--muted)"}`}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function Info({ entry, root, measured }: { entry: RemoteEntry; root: boolean; measured?: string }) {
  const Icon = root ? HardDrive : entry.dir ? Folder : isPackage(entry.name) ? Package : File;
  return (
    <>
      <Icon
        size={18}
        className={`shrink-0 ${entry.dir ? "text-(--accent)" : "text-(--muted)"}`}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate font-medium" title={entry.name}>
        {entry.name}
      </span>
      <span className="hidden text-xs text-(--muted) tabular-nums sm:inline">
        {!root && stamp(entry.modified)}
      </span>
      <span className="w-20 shrink-0 text-end text-xs text-(--muted) tabular-nums">
        {root
          ? entry.size > 0 && t("free", { size: size(entry.size) })
          : entry.dir
            ? measured
            : size(entry.size)}
      </span>
    </>
  );
}

function NameDialog({
  title,
  yes,
  start = "",
  onName,
  onClose,
}: {
  title: string;
  yes: string;
  start?: string;
  onName: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(start);
  const { busy, error, run } = useAction();
  const fits = name.trim() !== "" && name.trim() !== start && !/[/\\]/.test(name);
  const go = () => run(() => onName(name.trim()));
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button look="primary" busy={busy} disabled={!fits} onClick={go}>
            {yes}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (fits && !busy) void go();
        }}
      >
        <Field
          label={t("new_name")}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </form>
      <ActionError text={error} />
    </Dialog>
  );
}
