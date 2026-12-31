import {
  ChevronRight,
  CopyPlus,
  Disc3,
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
  RefreshCw,
  Ruler,
  Search,
  Trash2,
  Upload,
  Usb,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { api, type Console, errorText, type RemoteEntry, type RemoteFolder } from "../api";
import { isPackage, join, size, stamp } from "../format";
import { FindDialog } from "../FindDialog";
import { FolderDialog } from "../FolderDialog";
import { notify } from "../notices";
import { PlaceDialog } from "../PlaceDialog";
import { canPreview, Preview } from "../Preview";
import { driveName, folderHint } from "../places";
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
  Spinner,
  useAction,
} from "../ui";

type Open =
  | { what: "send" | "folder" }
  | { what: "find"; words: string }
  | { what: "rename" | "look"; entry: RemoteEntry }
  | { what: "delete" | "copy" | "place" | "move"; names: string[] };

const SORT = "ps3upload.files.sort";
const SORTS = ["name", "date", "size"] as const;
type Sort = (typeof SORTS)[number];

/** So many rows at first, and as many more whenever the end comes near: a folder can have thousands. */
const ROWS = 150;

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
  /** By their whole path: an answer can come after another folder was opened. */
  const [measured, setMeasured] = useState<Record<string, string>>({});
  const [rows, setRows] = useState(ROWS);
  const [words, setWords] = useState("");
  const [sort, setSort] = useState<Sort>(() => SORTS.find((s) => s === localStorage.getItem(SORT)) ?? "name");
  const [reading, setReading] = useState(false);
  const install = useAction();
  const latest = useRef(0);

  const load = useCallback(async () => {
    // A slow answer for a folder that was left must not replace the one that is open.
    const mine = ++latest.current;
    setReading(true);
    try {
      const next = await api.files(console.id, path);
      if (mine === latest.current) {
        setFolder(next);
        setProblem(null);
      }
    } catch (e) {
      if (mine === latest.current) setProblem(errorText(e));
    } finally {
      if (mine === latest.current) setReading(false);
    }
  }, [console.id, path]);

  useEffect(() => {
    setFolder(null);
    setProblem(null);
    setChosen(new Set());
    setMeasured({});
    setRows(ROWS);
    setWords("");
    void load();
  }, [load]);

  const wanted = words.trim().toLowerCase();
  const found = (folder?.entries ?? []).filter((e) => !wanted || e.name.toLowerCase().includes(wanted) || (path === "/" && driveName(e.name).toLowerCase().includes(wanted)));
  // Folders stay before files. By name is how they come.
  const shown =
    sort === "name" || path === "/"
      ? found
      : found.toSorted((a, b) => Number(b.dir) - Number(a.dir) || (sort === "size" ? b.size - a.size : b.modified.localeCompare(a.modified)));
  const count = shown.length;
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!end.current || rows >= count) return;
    const near = new IntersectionObserver((seen) => seen.some((s) => s.isIntersecting) && setRows((n) => n + ROWS), { rootMargin: "1500px" });
    near.observe(end.current);
    return () => near.disconnect();
  }, [rows, count]);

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
      const full = join(path, name);
      setMeasured((all) => ({ ...all, [full]: "…" }));
      try {
        const { bytes, files, folders, whole } = await api.measure(console.id, full);
        setMeasured((all) => ({ ...all, [full]: `${whole ? "" : "≥ "}${size(bytes)}` }));
        notify({
          tone: "info",
          title: t("size_of", { name, size: size(bytes) }),
          body: whole ? t("size_more", { files, folders }) : t("size_part"),
        });
      } catch (e) {
        setMeasured(({ [full]: _, ...rest }) => rest);
        throw e;
      }
    });

  const doing = useRef<Act>(() => undefined);
  doing.current = (what, entry) => {
    if (what === "open") {
      if (entry.dir) onPath(join(path, entry.name));
      else setOpen({ what: "look", entry });
    }
    else if (what === "choose") toggle(entry.name);
    else if (what === "size") void measure(entry.name);
    else if (what === "rename") setOpen({ what, entry });
    else if (what === "install") {
      setStarted(null);
      void install.run(async () => {
        await api.install(console.id, join(path, entry.name));
        setStarted(entry.name);
      });
    } else setOpen({ what, names: [entry.name] });
  };
  // Always the same one, so that a row is drawn again only when something in it changed.
  const act = useCallback<Act>((what, entry) => doing.current(what, entry), []);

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
                label={i === 0 ? driveName(part) : part}
                last={i === parts.length - 1}
                onClick={() => onPath(`/${parts.slice(0, i + 1).join("/")}`)}
              />
            </span>
          ))}
          <span className="ms-auto">
            <IconButton label={t("files_again")} disabled={reading} onClick={() => void load()}>
              {reading ? <Spinner /> : <RefreshCw size={16} />}
            </IconButton>
          </span>
        </nav>
        {folder && !problem && path !== "/" && folder.entries.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-9 cursor-pointer items-center gap-2.5 ps-3 pe-2 text-sm text-(--muted)">
              <input
                type="checkbox"
                className="size-4 accent-(--color-accent-solid)"
                aria-label={t("files_choose_all")}
                checked={count > 0 && shown.every((e) => chosen.has(e.name))}
                onChange={(e) => setChosen(new Set(e.target.checked ? shown.map((one) => one.name) : []))}
              />
              <span className="max-sm:hidden">{t("files_choose_all")}</span>
            </label>
            <label className="relative ms-auto min-w-40 flex-1 sm:max-w-72">
              <Search size={15} aria-hidden className="absolute start-3.5 top-1/2 -translate-y-1/2 text-(--muted)" />
              <input type="search" className="field rounded-full! py-1.5! ps-9!" aria-label={t("picker_find")} placeholder={t("picker_find")} value={words} onChange={(e) => setWords(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && wanted && setOpen({ what: "find", words: words.trim() })} />
            </label>
            {wanted && <Button onClick={() => setOpen({ what: "find", words: words.trim() })}>{t("find_all")}</Button>}
            <select
              className="field w-auto! rounded-full! py-1.5! text-sm!"
              aria-label={t("games_sort")}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as Sort);
                localStorage.setItem(SORT, e.target.value);
              }}
            >
              {SORTS.map((s) => (
                <option key={s} value={s}>
                  {t(`games_by_${s}`)}
                </option>
              ))}
            </select>
          </div>
        )}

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
        <ul className={count ? "card divide-y divide-(--line) overflow-hidden" : ""}>
          {folder.entries.length > 0 && count === 0 && (
            <li>
              <Empty icon={FolderOpen} title={t("picker_not_found")} />
            </li>
          )}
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
          {shown.slice(0, rows).map((entry) => (
            <Row
              key={entry.name}
              entry={entry}
              root={path === "/"}
              hint={folderHint(join(path, entry.name))}
              chosen={chosen.has(entry.name)}
              measured={measured[join(path, entry.name)]}
              busy={install.busy}
              act={act}
            />
          ))}
          {rows < count && <li ref={end} aria-hidden className="skeleton h-12" />}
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
      {open?.what === "find" && (
        <FindDialog
          console={console.id}
          words={open.words}
          path={path}
          onClose={close}
          onOpen={(folder) => {
            close();
            onPath(folder);
          }}
        />
      )}
      {open?.what === "look" && (
        <Preview console={console.id} path={join(path, open.entry.name)} entry={open.entry} onCopy={() => setOpen({ what: "copy", names: [open.entry.name] })} onClose={close} />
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
            let left = open.names;
            try {
              for (const name of open.names) {
                await api.remove(console.id, join(path, name));
                left = left.filter((one) => one !== name);
              }
            } finally {
              // After a failure: what is still to be deleted, without those that are gone.
              setChosen(new Set(open.names.length > 1 ? left : []));
              if (left.length > 0) setOpen({ what: "delete", names: left });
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
            let left = open.names;
            for (const name of open.names) {
              await api.fetch(console.id, join(path, name), into);
              // Should a later one fail, those already queued must not be copied again.
              left = left.filter((one) => one !== name);
              setOpen({ what: "copy", names: left });
            }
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

type Act = (what: "open" | "choose" | "size" | "install" | "rename" | "copy" | "place" | "move" | "delete", entry: RemoteEntry) => void;

const Row = memo(function Row({
  entry,
  root,
  hint,
  chosen,
  measured,
  busy,
  act,
}: {
  entry: RemoteEntry;
  root: boolean;
  hint: string | null;
  chosen: boolean;
  measured: string | undefined;
  busy: boolean;
  act: Act;
}) {
  return (
    <li className={`flex items-center gap-1 pe-2 hover:bg-(--hover) ${chosen ? "bg-(--color-accent-soft)" : ""}`}>
      {!root && (
        <label className="grid min-h-12 w-10 shrink-0 cursor-pointer place-items-center ps-2">
          <input
            type="checkbox"
            aria-label={t("choose_entry", { name: entry.name })}
            className="size-4 accent-(--color-accent-solid)"
            checked={chosen}
            onChange={() => act("choose", entry)}
          />
        </label>
      )}
      {entry.dir || canPreview(entry) ? (
        <button type="button" className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-2 text-start" onClick={() => act("open", entry)}>
          <Info entry={entry} root={root} hint={hint} measured={measured} />
        </button>
      ) : (
        <div className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-2">
          <Info entry={entry} root={false} />
        </div>
      )}
      {!entry.dir && isPackage(entry.name) && (
        <IconButton label={`${t("install")}: ${entry.name}`} disabled={busy} onClick={() => act("install", entry)}>
          <PackagePlus size={17} />
        </IconButton>
      )}
      {!root && (
        <Menu
          label={t("more_for", { name: entry.name })}
          items={[
            { label: t("copy_here"), icon: Download, onClick: () => act("copy", entry) },
            { label: t("copy_to"), icon: CopyPlus, onClick: () => act("place", entry) },
            ...(entry.dir ? [{ label: t("show_size"), icon: Ruler, onClick: () => act("size", entry) }] : []),
            ...(entry.can_change
              ? [
                  { label: t("move_to"), icon: FolderInput, onClick: () => act("move", entry) },
                  { label: t("rename"), icon: Pencil, onClick: () => act("rename", entry) },
                  { label: t("delete"), icon: Trash2, danger: true, onClick: () => act("delete", entry) },
                ]
              : []),
          ]}
        />
      )}
    </li>
  );
});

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

function Info({ entry, root, hint, measured }: { entry: RemoteEntry; root: boolean; hint?: string | null; measured?: string }) {
  const Icon = root ? (entry.name.startsWith("dev_usb") ? Usb : entry.name === "dev_bdvd" ? Disc3 : HardDrive) : entry.dir ? Folder : isPackage(entry.name) ? Package : File;
  return (
    <>
      <Icon
        size={18}
        className={`shrink-0 ${entry.dir ? "text-(--accent)" : "text-(--muted)"}`}
        aria-hidden
      />
      <span className="min-w-0 flex-1" title={entry.name}>
        <span className="block truncate font-medium">{root ? driveName(entry.name) : entry.name}</span>
        {hint && <span className="block truncate text-xs text-(--muted)">{hint}</span>}
      </span>
      <span className="hidden text-xs text-(--muted) tabular-nums sm:inline">
        {!root && stamp(entry.modified)}
      </span>
      <span className={`shrink-0 text-end text-xs text-(--muted) tabular-nums sm:w-20 ${entry.dir && !root && !measured ? "max-sm:hidden" : ""}`}>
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
