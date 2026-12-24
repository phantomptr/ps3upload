import {
  ChevronRight,
  Download,
  File,
  Folder,
  FolderPlus,
  FolderTree,
  HardDrive,
  Package,
  PackagePlus,
  Pencil,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemoteEntry, type RemoteFolder } from "../api";
import { isPackage, join, size, stamp } from "../format";
import { LocalPicker } from "../LocalPicker";
import { SendDialog } from "../SendDialog";
import { t } from "../strings";
import {
  ActionError,
  Button,
  Confirm,
  Dialog,
  Field,
  IconButton,
  Notice,
  Page,
  Spinner,
  useAction,
} from "../ui";

type Open =
  | { what: "send" | "folder" }
  | { what: "rename" | "delete" | "copy"; entry: RemoteEntry };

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
    void load();
  }, [load]);

  const parts = path.split("/").filter(Boolean);
  const close = () => setOpen(null);
  const changed = () => {
    close();
    void load();
  };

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
              <ChevronRight size={16} className="shrink-0 text-(--muted)" aria-hidden />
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
      {!folder && !problem && <Spinner />}

      {folder && !problem && (
        <ul className="space-y-2">
          {folder.entries.length === 0 && (
            <li className="card p-10 text-center text-(--muted)">{t("folder_empty")}</li>
          )}
          {folder.entries.map((entry) => {
            const full = join(path, entry.name);
            return (
              <li
                key={entry.name}
                className="card flex flex-wrap items-center justify-end gap-1 pr-2 hover:bg-(--float)"
              >
                {entry.dir ? (
                  <button
                    type="button"
                    className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-4 text-left max-sm:basis-full"
                    onClick={() => onPath(full)}
                  >
                    <Info entry={entry} root={path === "/"} />
                  </button>
                ) : (
                  <div className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-4 max-sm:basis-full">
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
                  <IconButton
                    label={`${t("copy_here")}: ${entry.name}`}
                    onClick={() => setOpen({ what: "copy", entry })}
                  >
                    <Download size={17} />
                  </IconButton>
                )}
                {entry.can_change && (
                  <>
                    <IconButton
                      label={`${t("rename")}: ${entry.name}`}
                      onClick={() => setOpen({ what: "rename", entry })}
                    >
                      <Pencil size={17} />
                    </IconButton>
                    <IconButton
                      danger
                      label={`${t("delete")}: ${entry.name}`}
                      onClick={() => setOpen({ what: "delete", entry })}
                    >
                      <Trash2 size={17} />
                    </IconButton>
                  </>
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
          title={t("delete_ask", { name: open.entry.name })}
          body={t(open.entry.dir ? "delete_folder_body" : "delete_file_body")}
          yes={t("delete")}
          onYes={async () => {
            await api.remove(console.id, join(path, open.entry.name));
            await load();
          }}
          onClose={close}
        />
      )}
      {open?.what === "copy" && (
        <CopyDialog
          onClose={close}
          onFolder={async (into) => {
            await api.fetch(console.id, join(path, open.entry.name), into);
            onSent();
          }}
        />
      )}
      </div>
    </Page>
  );
}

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

function Info({ entry, root }: { entry: RemoteEntry; root: boolean }) {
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
      <span className="w-20 shrink-0 text-right text-xs text-(--muted) tabular-nums">
        {root
          ? entry.size > 0 && t("free", { size: size(entry.size) })
          : !entry.dir && size(entry.size)}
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

function CopyDialog({
  onFolder,
  onClose,
}: {
  onFolder: (path: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [into, setInto] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Dialog
      title={t("choose_folder")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            look="primary"
            busy={busy}
            disabled={!into}
            onClick={() => run(() => onFolder(into!))}
          >
            {t("choose_this")}
          </Button>
        </>
      }
    >
      <LocalPicker onFolder={setInto} />
      <ActionError text={error} />
    </Dialog>
  );
}
